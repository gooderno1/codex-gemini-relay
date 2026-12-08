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

// Only the path supplied by thread/read is eligible. A previous turn is never
// evidence of the current turn's permissions, including after a resume.
export async function readTurnPolicy(file, thread, turn, cwd, sessions = path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), "sessions")) {
  if (!file) return null;
  try {
    const [base, target, root] = await Promise.all([realpath(sessions), realpath(file), realpath(cwd)]);
    const rel = path.relative(base, target);
    if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel) ||
        !path.basename(target).endsWith("-" + thread + ".jsonl")) return null;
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
    if (meta?.id !== thread || liveTurn !== turn || context?.turn_id !== turn || path.relative(root, await realpath(context.cwd)) !== "") return null;
    return context;
  } catch { return null; }
}
export async function chatPolicy(...args) {
  return policyMode(await readTurnPolicy(...args));
}
