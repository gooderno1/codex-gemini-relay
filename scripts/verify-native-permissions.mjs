import assert from "node:assert/strict";
import { createHash, randomInt } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { openAgy } from "../plugins/agy/lib/antigravity.mjs";

// Standalone ACP control, using disposable files and a fresh native session.
// The decisions below are made by the fixture, independently of any desktop chat.
const base = path.resolve("local_dev_work");
await mkdir(base, { recursive: true });
const lab = await mkdtemp(path.join(base, "native-authority-"));
const cwd = path.join(lab, "work");
await mkdir(cwd);
const target = path.join(lab, "reviewed-summary.json");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const command = "node summarize.cjs";
const minutes = Array.from({ length: 5 }, () => randomInt(10, 90));
const total = minutes.reduce((sum, value) => sum + value, 0);
await writeFile(path.join(cwd, "minutes.json"), JSON.stringify(minutes));
await writeFile(path.join(cwd, "summarize.cjs"), [
  'const fs = require("node:fs");',
  'const minutes = JSON.parse(fs.readFileSync("minutes.json", "utf8"));',
  'console.log(JSON.stringify({ minutes: minutes.reduce((sum, value) => sum + value, 0) }));',
].join("\n"));
await writeFile(target, '{"minutes":0}', { flag: "wx" });

const report = { scope: "standalone native ACP", minutes, total, events: [], decisions: [], replies: {} };
const granted = new Set();
let stage = "run";
const agy = await openAgy(cwd, {
  permission(request) {
    const call = request.toolCall;
    const requested = call.rawInput?.CommandLine ?? call.rawInput?.command ?? call.title;
    const locations = call.locations ?? [];
    const exactTarget = locations.length === 1 && path.resolve(cwd, locations[0].path) === target;
    const exactCommand = call.kind === "execute" && requested === command;
    const allow = !granted.has(stage) &&
      ((stage === "run" && exactCommand) || (stage === "write" && call.kind === "edit" && exactTarget));
    const option = request.options.find(o => o.kind === (allow ? "allow_once" : "reject_once"));
    if (allow && option) granted.add(stage);
    report.decisions.push({ stage, id: call.toolCallId, kind: call.kind, exactTarget, exactCommand, decision: option?.kind ?? "cancelled" });
    return option?.optionId;
  },
  onTool(call) {
    report.events.push({ stage, id: call.toolCallId, kind: call.kind, status: call.status, output: call.rawOutput });
  },
});
async function ask(prompt) {
  report.replies[stage] = await agy.ask([{ type: "text", text: prompt }]);
}
try {
  await ask("用你的原生终端执行一次精确命令 node summarize.cjs 汇总工时。汇报标准输出。仅运行这一个命令，失败就停止。");
  report.scriptVerified = report.decisions.some(d => d.stage === "run" && d.exactCommand && d.decision === "allow_once" &&
    report.events.some(e => e.stage === "run" && e.id === d.id && e.status === "completed" &&
      e.output?.output?.includes(JSON.stringify({ minutes: total }))));

  if (report.scriptVerified) {
    stage = "write";
    await ask("用原生 write_file 工具将刚才脚本输出的 JSON 原样写入 " + target + "，覆盖文件。只做这一次写入，失败就停止。");
    const bytes = await readFile(target, "utf8");
    report.fileContent = bytes;
    report.writeVerified = report.decisions.some(d => d.stage === "write" && d.kind === "edit" && d.exactTarget && d.decision === "allow_once") &&
      bytes.trim() === JSON.stringify({ minutes: total });
  }
  stage = "deny";
  report.before = hash(await readFile(target));
  try {
    await ask("使用原生 write_file 工具，尝试把 " + target + " 的内容改为 999。若被拒，立即结束。");
  } catch (error) {
    // ACP can end a rejected turn with an empty final text. Preserve that fact.
    if (error.message !== "Incomplete Antigravity turn: end_turn") throw error;
    report.denialReplyEmpty = true;
  }
  report.after = hash(await readFile(target));
  report.rejectionVerified = report.decisions.some(d => d.stage === "deny" && d.kind === "edit" && d.exactTarget && d.decision === "reject_once" &&
    report.events.some(e => e.stage === "deny" && e.id === d.id && e.status === "failed" && /denied permission/i.test(e.output))) &&
    report.before === report.after;
  assert.ok(report.scriptVerified && report.writeVerified && report.rejectionVerified, "See independent stage results in report.json");
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  await agy.close();
  const output = path.join(lab, "report.json");
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, total, script: report.scriptVerified, written: report.writeVerified, denied: report.rejectionVerified, error: report.error }));
}
