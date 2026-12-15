import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import path from "node:path";

export function policyMode(context) {
  const sandbox = context?.sandbox_policy;
  const profile = context?.permission_profile;
  if (context?.approval_policy === "never" && sandbox?.type === "danger-full-access" &&
      profile?.type === "disabled" && Object.keys(sandbox).length === 1 && Object.keys(profile).length === 1)
    return "full";
  if (profile?.type === "managed" && profile.file_system?.type === "restricted" &&
      ["restricted","enabled"].includes(profile.network) && Array.isArray(profile.file_system.entries) &&
      ["never","on-request","untrusted","on-failure"].includes(context.approval_policy) &&
      ["workspace-write", "read-only"].includes(sandbox?.type)) return sandbox.type;
  return "unknown";
}

// Reverting a turn can create a new rollout for the SAME chat. Its UUIDv7
// suffix identifies the revision, not the chat or a turn in the new rollout.
const revision = /_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jsonl$/i;
function matchesRollout(name, thread) {
  if (name.endsWith("-" + thread + ".jsonl")) return true;
  const suffix = revision.exec(name);
  return !!suffix && name.slice(0, suffix.index).endsWith("-" + thread);
}

// Only inspect the exact file selected by thread/read. Never look for a
// sibling with a matching id or fall back to a previous turn's permissions.
export async function inspectTurnPolicy(file, thread, turn, cwd, sessions = path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), "sessions")) {
  if (!file) return {reason:"Codex 未提供当前聊天的会话记录路径。"};
  try {
    const [base, target, root] = await Promise.all([realpath(sessions), realpath(file), realpath(cwd)]);
    const rel = path.relative(base, target);
    if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
      return {reason:"当前记录位于 Codex 会话目录之外。"};
    if (!matchesRollout(path.basename(target), thread))
      return {reason:"会话记录文件名与当前聊天标识或支持的文件名格式不符。"};
    const stream = createReadStream(target, { encoding: "utf8" });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    let meta, context, liveTurn;
    try {
      for await (const line of lines) {
        if (!line.includes('"session_meta"') && !line.includes('"turn_context"') &&
            !/"(?:task_started|task_complete|turn_aborted|task_aborted|turn_interrupted|shutdown_complete)"/.test(line)) continue;
        const row = JSON.parse(line);
        if (row.type === "session_meta") meta = row.payload;
        if (row.type === "turn_context") context = row.payload;
        if (row.type === "event_msg") {
          if (row.payload?.type === "task_started") liveTurn = row.payload.turn_id;
          else if (["task_complete","turn_aborted","task_aborted","turn_interrupted","shutdown_complete"].includes(row.payload?.type) &&
              (!row.payload.turn_id || row.payload.turn_id === liveTurn)) liveTurn = null;
        }
      }
    } finally { lines.close(); stream.destroy(); }
    if (meta?.id !== thread) return {reason:"会话记录中的聊天标识不匹配。"};
    if (liveTurn !== turn) return {reason:"会话记录中没有匹配的进行中回合。"};
    if (context?.turn_id !== turn) return {reason:"会话记录中尚未找到本回合的权限信息。"};
    if (path.relative(root, await realpath(context.cwd)) !== "")
      return {reason:"本回合的工作目录与当前项目不匹配。"};
    if (policyMode(context) === "unknown") return {reason:"插件无法确认本回合的审批或沙箱权限配置。"};
    return {context};
  } catch (error) {
    return {reason:error instanceof SyntaxError ? "无法解析本回合的会话记录。" : "无法读取本回合的会话记录或核实工作目录。"};
  }
}
export async function readTurnPolicy(...args) {
  return (await inspectTurnPolicy(...args)).context ?? null;
}
export async function chatPolicy(...args) {
  return policyMode(await readTurnPolicy(...args));
}
