import assert from "node:assert/strict";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { exec, executable, openCodex } from "../plugins/agy/lib/process.mjs";
import { command } from "../plugins/agy/overlay/overlay.mjs";

const out = process.argv[2];
if (!out) throw new Error("指定本地验收 JSON 的保存路径");
const checkPanel = process.argv.includes("--panel");
const checkResets = process.argv.includes("--resets");
const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
const rpc = await openCodex(process.cwd());
const result = { version: pkg.version };
if (checkPanel) result.positions = [];

async function verifyReportedResets(state) {
  const [usage, account] = await Promise.all([
    exec(executable("agy"), ["usage", "--json"], { windowsHide: true, timeout: 25000 }),
    rpc.request("account/rateLimits/read"),
  ]);
  const source = JSON.parse(usage.stdout);
  assert.equal(source.status, "SUCCESS");
  const agyTimes = source.command.data.groups.flatMap(group => group.buckets.map(b => Date.parse(b.reset_time)));
  const limits = Object.values(account.rateLimitsByLimitId ?? {});
  if (!limits.length) limits.push(account.rateLimits);
  const codexTimes = limits.flatMap(b => [b?.primary, b?.secondary].filter(Boolean).map(w => w.resetsAt * 1000));
  const [agy, codex] = state.data.groups;
  for (const [group, rawTimes] of [[agy, agyTimes], [codex, codexTimes]]) {
    const reported = group.rows.map(r => r.reset == null ? null : Date.parse(r.reset));
    assert.deepEqual(reported, rawTimes.map(ms => Number.isFinite(ms) && ms > 0 ? ms : null));
  }
  assert.equal(agy.manualResetsRemaining, null);
  assert.equal(codex.manualResetsRemaining, account.rateLimitResetCredits?.availableCount ?? null);
  return { matched: true, windowsWithTime: [agyTimes, codexTimes].map(times => times.filter(ms => ms > 0).length),
    codexCountProvided: codex.manualResetsRemaining != null };
}

async function paintedAfter(previous, timeout) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try { last = await command(); } catch { last = null; }
    if (last?.version === pkg.version && last.mode === "visible" && (!checkPanel || last.anchorMode === "accessibility") &&
      last.foregroundMatches && last.ownerMatches && last.clickThrough &&
      last.nativeVisible && last.aboveOwner && last.systemTopmost === false &&
      last.paintedAt && last.data?.checked === last.paintedAt) {
      assert.deepEqual(last.data.groups.map(g => g.name), ["agy", "Codex"]);
      assert.ok(last.data.groups.every(g => g.rows.some(r => Number.isFinite(r.value))));
      if (checkPanel) {
        const [px, py, pw, ph] = last.panelBounds;
        const [cx, cy, cw, ch] = last.bounds;
        const gap = Math.round(12 * last.dpi / 96);
        const border = Math.max(1, Math.round(last.dpi / 96));
        if (last.layout === "full") {
          assert.ok(Math.abs(cy - (py + ph) - gap) <= 1);
          assert.ok(Math.abs(cx - px) <= 2 * border && Math.abs(cx + cw - px - pw) <= border);
        } else {
          assert.ok(cy >= py + ph + gap || cx + cw <= px - gap || cx >= px + pw + gap || cy + ch <= py - gap);
        }
        const position = { panel: last.panelBounds, quota: last.bounds, dpi: last.dpi };
        if (JSON.stringify(position) !== JSON.stringify(result.positions.at(-1))) result.positions.push(position);
      }
      if (last.paintedAt !== previous) return last;
    }
    await delay(1000);
  }
  throw new Error("期限内未在前台 Codex 观察到更新的额度卡，最后状态 " + [last?.mode || "无实例", last?.anchorMode].filter(Boolean).join(" / "));
}
try {
  const { thread } = await rpc.request("thread/start", { cwd: process.cwd(), ephemeral: true });
  const { data } = await rpc.request("mcpServerStatus/list", {
    threadId: thread.id, serverName: "agy-local", detail: "full",
  });
  assert.equal(data.find(s => s.name === "agy-local")?.runtimeStatus, "connected");
  result.first = await paintedAfter(null, 45000);
  await writeFile(out, JSON.stringify(result, null, 2));
  const { file } = await command("snapshot");
  assert.ok(file);
  await copyFile(file, path.join(path.dirname(out), path.parse(out).name + ".png"));
  console.log("已留存卡片真实绘制结果，正等待自动刷新。");
  result.second = await paintedAfter(result.first.paintedAt, 170000);
  if (checkResets) result.resetCheck = await verifyReportedResets(result.second);
  await writeFile(out, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({
    bounds: result.second.bounds, windows: result.second.data.groups.map(g => g.rows.length),
    refreshed: result.second.paintedAt !== result.first.paintedAt, clickThrough: result.second.clickThrough,
  }));
} finally {
  await rpc.close();
}
await delay(2300);
const independent = await command();
assert.equal(independent.version, pkg.version);
assert.equal(independent.lifetime, "windows-session");
result.survivedHostExit = true;
await writeFile(out, JSON.stringify(result, null, 2));
