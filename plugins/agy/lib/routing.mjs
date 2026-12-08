import { openCodex } from "./process.mjs";

export const setupHint = "首次安装或更新斜杠命令后，在 Codex 桌面端选择「文件 → 新建窗口」。再到「设置 → Hooks」逐项审阅 agy 的「登记本条消息」「核对接单与工具顺序」「核对最终回执」。";
const required = ["userPromptSubmit", "preToolUse", "stop"];
export function hasRoutingHooks(data) {
  return data.some(entry => required.every(event => entry.hooks?.some(h =>
    h.pluginId === "agy@codex-agy-local" && h.eventName === event &&
    h.enabled && ["trusted", "managed"].includes(h.trustStatus))));
}
let last;
export async function routingReady(cwd, existing, refresh = false) {
  if (!refresh && last?.cwd === cwd && Date.now() < last.expires) return last.ready;
  let rpc = existing, ready = false;
  try {
    rpc ??= await openCodex(cwd);
    const result = await rpc.request("hooks/list", {cwds:[cwd]});
    ready = hasRoutingHooks(result.data);
  } catch { /* An unavailable host cannot attest that all three guards run. */ }
  finally { if (!existing && rpc) await rpc.close(); }
  last = {cwd, ready, expires: Date.now() + 30000};
  return ready;
}
