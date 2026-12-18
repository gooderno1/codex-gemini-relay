import assert from "node:assert/strict";
import test from "node:test";
import {checkLocalChanges, checkRelease, failedInstall, latestRelease} from "../scripts/update.mjs";
import {readFile} from "node:fs/promises";
import pkg from "../package.json" with {type:"json"};
import {compareVersions, version} from "../plugins/agy/lib/version.mjs";

test("the package, plugin cache, UI resources and Windows card use the same stable version", async () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.version, version);
  for (const file of ["frontdesk.html","ui.html",".mcp.json"]) {
    const source = await readFile(new URL("../plugins/agy/" + file, import.meta.url), "utf8");
    const marker = file === ".mcp.json" ? "'agy', '" + version + "'" : 'version: "' + version + '"';
    assert.ok(source.includes(marker), file + " version mismatch");
  }
  for (const file of ["TrayHost.cs", "WindowSettings.cs"]) {
    const source = await readFile(new URL("../plugins/agy/overlay/" + file, import.meta.url), "utf8");
    assert.ok(source.includes('"CODEX_AGY_RELEASE")??"' + version + '"'), file + " version mismatch");
  }
});

test("every check refreshes installation hooks independently of the release status", async () => {
  const pending = {status:"action_required", checks:[{name:"登记本条消息",status:"disabled"}]};
  let calls = 0;
  async function probe(...args) {
    assert.deepEqual(args, ["install", undefined, true]);
    calls++;
    return pending;
  }
  for (const [v,status] of [["1.0.0","ahead"],["2.0.0","current"],["3.0.0","available"]])
    assert.deepEqual(await checkRelease("install","2.0.0",async()=>({version:v}),probe),
      {installed:"2.0.0", latest:v, status, hooks:pending});
  assert.equal(calls, 3);
});

test("offline version checks retain hook results and failed hook reads retain versions", async () => {
  const fail = async () => { throw Error("offline"); };
  const offline = await checkRelease("install",version,fail,async()=>({status:"ready"}));
  assert.equal(offline.status, "error");
  assert.equal(offline.message, "offline");
  assert.equal(offline.hooks.status, "ready");
  const unread = await checkRelease("install",version,async()=>({version}),fail);
  assert.equal(unread.status, "current");
  assert.equal(unread.hooks.status, "unknown");
});

test("update errors report the registration after installation, even if verification failed", async () => {
  const hooks = {status:"action_required",checks:[{status:"review_required"}]};
  const steps = [{id:"verify-install",status:"failed",remedy:"主插件核验失败"}];
  const unavailable = async () => { throw Error("private details"); };
  const result = await failedInstall({steps,hooks},version,async()=>({version}),unavailable);
  assert.deepEqual([result.status,result.latest,result.installed,result.hooks],["error",version,version,hooks]);
  assert.match(result.message,/verify-install.*主插件/);
  const partial = await failedInstall({steps,hooks:{status:"not_checked"}},version,async()=>({version:"0.9.0"}),async()=>hooks);
  assert.equal(partial.installed,"0.9.0");
  assert.deepEqual(partial.hooks,hooks);
  const unknown = await failedInstall({steps},version,unavailable,unavailable);
  assert.equal(unknown.status,"error");
  assert.equal(unknown.hooks.status,"unknown");
  assert.doesNotMatch(JSON.stringify(unknown),/private details/);
});

test("select only complete stable tags and compare multi-digit versions numerically", () => {
  const oid = "a".repeat(40);
  const refs = ["v0.4.2","v0.4.11","v0.4.11^{}","v0.4.12-dev.2","v0.4.8","v1","v0.05.0"];
  assert.deepEqual(latestRelease(refs.map(ref => oid + "\trefs/tags/" + ref).join("\n")), {version:"0.4.11",object:oid});
  assert.throws(() => latestRelease(""), /正式版标签/);
});

test("a stable card replaces its development build and never downgrades a newer card", () => {
  assert.ok(compareVersions("0.4.1","0.4.1-dev.10") > 0);
  assert.ok(compareVersions("0.4.1-dev.2","0.4.1-dev.10") < 0);
  assert.ok(compareVersions("0.4.10","0.4.2") > 0);
  assert.equal(compareVersions("0.4.1","0.4.1"), 0);
});

test("updater preserves unrelated root and docs notes even when registration lags behind HEAD", () => {
  const status = " M AGENTS.md\0?? docs/私人 笔记.txt\0?? local.md\0";
  checkLocalChanges(status, "");
  checkLocalChanges(status, "package.json\0plugins/agy/server.mjs\0");
  assert.throws(() => checkLocalChanges(status, "agents.md\0"), /AGENTS\.md/);
  assert.throws(() => checkLocalChanges(status, "docs/私人 笔记.txt\0"), /私人 笔记/);
});

test("updater names unsafe changes and protects staged files, deletions and runtime content", () => {
  for (const record of ["M  AGENTS.md"," D README.md","UU docs/guide.md","?? test/check.test.mjs",
    " M plugins/agy/lib/frontdesk-agent.md","?? desktop-prompts/extra.md"," M scripts/update.mjs"]) {
    assert.throws(() => checkLocalChanges("?? safe.txt\0"+record+"\0", ""), error =>
      error.message.includes(record.slice(3)) && !error.message.includes("safe.txt"));
  }
});
