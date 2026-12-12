import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { command } from "../plugins/agy/overlay/overlay.mjs";

const [out, ...stages] = process.argv.slice(2);
const allowed = ["chat", "chat-controls", "right-panel", "image-preview"];
if (!out || !stages.length || stages.some(s => !allowed.includes(s)))
  throw new Error("指定本机记录路径和要依次验证的状态，例如 chat right-panel chat");
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
const samples = [];
for (const expected of stages) {
  const until = Date.now() + 90000;
  let since = 0;
  let verified = false;
  let last;
  while (Date.now() < until) {
    try { last = await command(); } catch { last = null; }
    const chat = expected === "chat" || expected === "chat-controls";
    const matches = last?.version === version && last.lifetime === "windows-session" && (chat ?
      last.mode === "visible" && last.foregroundMatches && last.ownerMatches && last.clickThrough && last.paintedAt &&
        (expected !== "chat-controls" || (last.modeAvailable && last.modeReadOnly === false && last.fullExecutionVisible)) &&
        last.nativeVisible && last.aboveOwner && last.systemTopmost === false :
      last.mode === "hidden" && last.reason === expected && last.nativeVisible === false);
    if (!matches) since = 0;
    else if (!since) since = Date.now();
    else if (Date.now() - since >= 450) {
      samples.push({ expected, at: new Date().toISOString(), mode: last.mode, reason: last.reason,
        nativeVisible: last.nativeVisible, aboveOwner: last.aboveOwner, systemTopmost: last.systemTopmost,
        anchorMode: last.anchorMode, foregroundMatches: last.foregroundMatches,
        modeAvailable: last.modeAvailable, modeReadOnly: last.modeReadOnly, hookState: last.hookState });
      await writeFile(out, JSON.stringify({ version, samples }, null, 2));
      console.log(expected + " 已验证");
      verified = true;
      break;
    }
    await delay(180);
  }
  if (!verified)
    throw new Error(expected + " 未观察到，最近状态为 " + [last?.mode, last?.reason].filter(Boolean).join(" / "));
}
