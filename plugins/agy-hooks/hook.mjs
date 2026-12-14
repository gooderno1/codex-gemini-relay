import { readModeRegistry, registry, frontdeskMode, changeFrontdesk, selectedAt } from "./lib/registry.mjs";
import { rootKey, sha } from "./lib/history.mjs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { requestedTask } from "./lib/invocation.mjs";
import { admit, flow, finalReceipt, executionRule, inputBinding } from "./lib/workflow.mjs";
import { routingReady, setupHint } from "./lib/routing.mjs";
import { exec, executable, openCodex } from "./lib/process.mjs";

const id = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const context = additionalContext => ({hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext}});
const block = reason => ({decision:"block",reason});
const deny = permissionDecisionReason => ({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason}});
const intake = "本聊天的 agy 接待已开启。本轮先直接调用 agy_submit({}) 接单。" + executionRule;
const isCoordinator = name => /^(?:mcp__[\w-]*agy[-_]local__)?agy_(?:open|status|submit|review|perform)$/.test(name) ||
  /(?:^|__)(?:tool_search|search_tools|update_running_summary)$/.test(name);

async function hostTurn(cwd, thread, turn) {
  const rpc = await openCodex(cwd);
  try {
    const result = await rpc.request("thread/turns/list",{threadId:thread,limit:1,sortDirection:"desc",itemsView:"full"});
    const current = result.data[0];
    return current?.id === turn ? current : null;
  } finally { await rpc.close(); }
}
async function transferError(cwd, thread, turn) {
  const current = await hostTurn(cwd,thread,turn);
  const last = current?.items.findLast(i => i.type === "mcpToolCall" && ["agy_submit","agy_review"].includes(i.tool));
  if (!last || !(last.status === "failed" || last.result?.isError || last.error)) return null;
  return last.error?.message || last.result?.content?.find(v => v.type === "text")?.text || "宿主未准许或未完成本次转交。";
}

// The companion must go quiet when the main plugin has been disabled or
// removed. Its skill path is used only to recognize an explicit selection.
export async function enabledSkill(cwd) {
  const {stdout} = await exec(executable("codex"),
    ["plugin","list","--marketplace","codex-agy-local","--json"], {cwd, windowsHide:true, timeout:4000});
  const main = JSON.parse(stdout).installed.find(p => p.pluginId === "agy@codex-agy-local" && p.installed && p.enabled);
  if (!main || !/^\d+\.\d+\.\d+$/.test(main.version)) return null;
  return path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"),
    "plugins/cache/codex-agy-local/agy", main.version, "skills/agy/SKILL.md");
}

export async function route(input, ready = routingReady, lookupError = transferError, readTurn = hostTurn, findSkill) {
  const event = input?.hook_event_name;
  if (!["UserPromptSubmit","PreToolUse","Stop"].includes(event) || (input.agent_id && input.agent_id !== input.session_id) ||
      !input.cwd || !id.test(input.session_id) || !id.test(input.turn_id)) return {};
  const root = await rootKey(input.cwd), key = [root,input.session_id,input.turn_id];
  const reader = readModeRegistry();
  let db;
  try {
    const mode = frontdeskMode(reader,root,input.session_id);
    if (event === "UserPromptSubmit") {
      const parts = [{type:"text",text:input.prompt || ""}];
      if (!mode.active && !mode.turn && requestedTask(parts) === null && !parts[0].text.startsWith("[$")) return {};
      const skill = await findSkill?.(input.cwd);
      if (skill === null) return {};
      const explicit = requestedTask(parts,skill);
      if (explicit === "" || explicit?.trim().toLowerCase() === "off")
        return context("处理本聊天的接待开关命令。单独开启用 agy_open，退出用 agy_submit。");
      if (!mode.active && explicit === null) return mode.turn ? context("本聊天的 agy 接待已关闭。普通消息由 Codex 处理。") : {};
      if (!await ready(input.cwd)) {
        if (explicit !== null) return context("本条显式任务调用 agy_submit 接单。" + executionRule);
        return block("本聊天已选择 agy，宿主的逐条接待尚未就绪。" + setupHint);
      }
      db = registry(true);
      if (explicit !== null && !mode.active) changeFrontdesk(db,root,input.session_id,true,input.turn_id,mode);
      admit(db,key,input.prompt);
      return context(intake);
    }
    if (!reader) return {};
    let row = reader.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='frontdesk_flow'").get() ? flow(reader,key) : null;
    if (!row && !mode.turn) return {};
    const turnMs = input.turn_id[14] === "7" ? parseInt(input.turn_id.replaceAll("-","").slice(0,12),16) : null;
    if (!row && turnMs !== null && !mode.active &&
        reader.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='frontdesk_switches'").get() &&
        !selectedAt(reader,root,input.session_id,turnMs)) return {};
    const skill = await findSkill?.(input.cwd);
    if (skill === null) return {};
    if (!row) {
      // Recover a missed submission callback before allowing a tool or a final.
      // A switch clicked while a turn is already running applies to the next input.
      db = registry();
      if (turnMs !== null && !selectedAt(db,root,input.session_id,turnMs)) return {};
      const current = await readTurn(input.cwd,input.session_id,input.turn_id);
      if (!current) return event === "Stop" ? {continue:false,stopReason:"无法核对此回合的 agy 接单状态。"} : deny("无法核对此回合的 agy 接单状态。");
      if (turnMs === null && !selectedAt(db,root,input.session_id,(current.startedAt ?? Date.now()/1000)*1000)) return {};
      const user = current.items.findLast(i=>i.type==="userMessage");
      const explicit = user && requestedTask(user.content,skill);
      if (!user || explicit === "" || explicit?.trim().toLowerCase() === "off") return {};
      if (!await ready(input.cwd)) return {};
      admit(db,key);
      row = flow(db,key);
    }
    const final = finalReceipt(db ?? reader,key);
    if (event === "PreToolUse") {
      if (isCoordinator(input.tool_name || "")) return {};
      if (row.phase === "work" && !final) return {};
      return deny(final ? "本轮已有 agy 最终回执。请逐字回复。" : row.error || intake);
    }
    const expected = final?.answer ?? row.error;
    const last = String(input.last_assistant_message ?? "").replaceAll("\r\n","\n");
    if (expected && last === expected.replaceAll("\r\n","\n")) return {};
    if (!final && row.phase === "failed" && row.error)
      return {continue:false,stopReason:row.error};
    db ??= registry();
    const failure = !expected && await lookupError(input.cwd,input.session_id,input.turn_id);
    if (failure) {
      const reason = "本轮 agy 转交未完成。" + String(failure).slice(0,500);
      db.prepare("UPDATE frontdesk_flow SET phase='failed',error=? WHERE root=? AND thread=? AND turn=?").run(reason,...key);
      return {continue:false,stopReason:reason};
    }
    if (row.corrections >= 3)
      return {continue:false,stopReason:"宿主未能完成本轮 agy 接待或原文交付。请查看本轮工具记录。"};
    const next = expected ? "本轮最终回复须逐字等于已保存的 agy 回执。调用 agy_submit({}) 取回原文，只输出其 text。" :
      row.phase === "work" ? "本轮交办尚未验收。调用 agy_submit({}) 取回当前工作，核对已做操作。" + executionRule : intake;
    const reason = next + "\n接续编号 " + randomUUID();
    const ignored = JSON.parse(inputBinding(db,key)?.continuations ?? "[]");
    db.prepare("UPDATE frontdesk_inputs SET continuations=? WHERE root=? AND thread=? AND turn=?").run(JSON.stringify([...ignored,sha(reason)]),...key);
    db.prepare("UPDATE frontdesk_flow SET corrections=corrections+1 WHERE root=? AND thread=? AND turn=?").run(...key);
    return block(reason);
  } finally { db?.close(); reader?.close(); }
}

export async function runHook() {
  let input;
  try {
    process.stdin.setEncoding("utf8");
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    input = JSON.parse(raw);
    console.log(JSON.stringify(await route(input, routingReady, transferError, hostTurn, enabledSkill)));
  } catch (error) {
    const reason = "agy 接待检查失败。" + error.message;
    const result = input?.hook_event_name === "PreToolUse" ? deny(reason) :
      input?.hook_event_name === "Stop" ? {continue:false,stopReason:reason} : block(reason);
    console.log(JSON.stringify(result));
  }
}
