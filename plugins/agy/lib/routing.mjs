import { openCodex } from "./process.mjs";

export const setupHint = "在 Codex 选择「文件 → 新建窗口」，打开「设置 → Hooks」，逐项审阅并启用 agy 的「登记本条消息」「核对接单与工具顺序」「核对最终回执」。回到目标聊天查询 Hook 状态，三项就绪后发送 /agy 开启接待。";
const hookNames = {userPromptSubmit:"登记本条消息", preToolUse:"核对接单与工具顺序", stop:"核对最终回执"};
const required = Object.keys(hookNames);
function trusted(hook) {
  return hook.enabled === true && ["trusted", "managed"].includes(hook.trustStatus);
}
export function hasRoutingHooks(data) {
  return data.some(entry => required.every(event => entry.hooks?.some(h =>
    h.pluginId === "agy@codex-agy-local" && h.eventName === event && trusted(h))));
}
let last;
export async function hookStatus(cwd, existing, refresh = false) {
  if (!refresh && last?.cwd === cwd && Date.now() < last.expires) return last.report;
  let rpc = existing, report;
  try {
    rpc ??= await openCodex(cwd);
    const {data} = await rpc.request("hooks/list", {cwds:[cwd]});
    const entry = data.length === 1 && data[0];
    if (!Array.isArray(entry?.hooks) || entry.errors?.length) throw Error("Incomplete hook list");
    const checks = required.map(event => {
      const matches = entry.hooks.filter(h => h.eventName === event && h.pluginId === "agy@codex-agy-local");
      const status = matches.some(trusted) ? "ready" : !matches.length ? "missing"
        : matches.some(h => h.enabled) ? "review_required" : "disabled";
      return {event, name:hookNames[event], status};
    });
    report = hasRoutingHooks(data) ? {status:"ready", checks} : {status:"action_required", checks, hint:setupHint};
  } catch {
    report = {status:"unknown", hint:"未能读取当前项目的 Hook 状态。请在 Codex 新窗口复查。" + setupHint};
  }
  finally { if (!existing && rpc) await rpc.close(); }
  last = {cwd, report, expires: Date.now() + 30000};
  return report;
}
export async function routingReady(cwd, existing, refresh = false) {
  return (await hookStatus(cwd, existing, refresh)).status === "ready";
}
