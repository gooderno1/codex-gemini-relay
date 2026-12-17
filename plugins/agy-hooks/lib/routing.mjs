import { openCodex } from "./process.mjs";

export const hookPluginId = "agy-hooks@codex-agy-local";
export const setupHint = "在 Codex 选择「文件 → 新建窗口」，打开「设置 → Hooks」，逐项审阅并启用「agy 接待 Hooks」的「登记本条消息」「核对接单与工具顺序」「核对最终回执」。三项就绪后可发送 /agy 开启接待。";
const hookNames = {userPromptSubmit:"登记本条消息", preToolUse:"核对接单与工具顺序", stop:"核对最终回执"};
const required = Object.keys(hookNames);
function trusted(hook) {
  return hook.enabled === true && ["trusted", "managed"].includes(hook.trustStatus);
}
export function hasRoutingHooks(data) {
  return data.some(entry => required.every(event => entry.hooks?.some(h =>
    h.pluginId === hookPluginId && h.eventName === event && trusted(h))));
}
// One short-lived result per project. Manual rechecks supersede older in-flight results.
const projects = new Map();
export function hookStatus(cwd, existing, refresh = false) {
  const previous = projects.get(cwd);
  if (!refresh && previous && (previous.pending || Date.now() < previous.expires)) return previous.promise;
  const item = {pending:true};
  item.promise = readHooks(cwd, existing).then(report => {
    item.expires = Date.now() + (report.status === "unknown" ? 3000 : 30000);
    item.pending = false;
    return report;
  }, error => {
    if (projects.get(cwd) === item) projects.delete(cwd);
    throw error;
  });
  projects.delete(cwd);
  projects.set(cwd, item);
  if (projects.size > 32) projects.delete(projects.keys().next().value);
  return item.promise;
}
async function readHooks(cwd, existing) {
  let rpc = existing, report;
  try {
    rpc ??= await openCodex(cwd);
    const {data} = await rpc.request("hooks/list", {cwds:[cwd]});
    const entry = data.length === 1 && data[0];
    if (!Array.isArray(entry?.hooks) || entry.errors?.length) throw Error("Incomplete hook list");
    const checks = required.map(event => {
      const matches = entry.hooks.filter(h => h.eventName === event && h.pluginId === hookPluginId);
      const status = matches.some(trusted) ? "ready" : !matches.length ? "missing"
        : matches.some(h => h.enabled) ? "review_required" : "disabled";
      return {event, name:hookNames[event], status};
    });
    const hint = checks.some(c => c.status === "missing")
      ? "请检查「agy 接待 Hooks」组件是否已安装、启用，并在 Codex 新窗口复查。"
      : setupHint;
    const kiroReady = required.every(event => entry.hooks.some(h=>h.eventName===event && h.pluginId===hookPluginId &&
      trusted(h) && /[/\\]agy-hooks[/\\]1\.1\.\d+[/\\]hooks[/\\]hooks\.json$/i.test(h.sourcePath ?? "")));
    report = hasRoutingHooks(data) ? {status:"ready", checks,...(kiroReady ? {kiroReady:true}:{})} : {status:"action_required", checks, hint};
  } catch {
    report = {status:"unknown", hint:"未能读取当前项目的 Hook 状态。请在 Codex 新窗口复查。"};
  }
  finally { if (!existing && rpc) await rpc.close(); }
  return report;
}
export async function routingReady(cwd, existing, refresh = false) {
  return (await hookStatus(cwd, existing, refresh)).status === "ready";
}
