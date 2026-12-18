// Use the released updater and real Codex registry. Only the disposable origin
// gets a candidate tag. No external fetch, sign-in, model call or hook approval.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exec, executable } from "../plugins/agy/lib/process.mjs";
import { version } from "../plugins/agy/lib/version.mjs";
import hooks from "../plugins/agy-hooks/.codex-plugin/plugin.json" with {type:"json"};

if (process.platform !== "win32") throw Error("Windows only");
const repo = fileURLToPath(new URL("..", import.meta.url));
const codex = executable("codex"), market = "codex-agy-local", old = "0.9.0";
const temp = await realpath(tmpdir()), base = await mkdtemp(path.join(temp, "relay-update-"));
const origin = path.join(base, "origin"), home = path.join(base, ".codex");
const root = path.join(base, "合成安装 Relay");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(?:GIT_|CODEX_|PLUGIN_|OPENAI_|GEMINI_|GOOGLE_|NODE_OPTIONS$)/i.test(key)));
Object.assign(env, {
  HOME:base, USERPROFILE:base, CODEX_HOME:home, LOCALAPPDATA:path.join(base,"local"),
  APPDATA:path.join(base,"roaming"), TEMP:base, TMP:base, CODEX_AGY_DATA:path.join(base,"state"),
  CODEX_AGY_QUOTA_WORKER:"1", CODEX_AGY_CODEX_BINARY:codex, CODEX_AGY_BINARY:process.execPath,
  CODEX_AGY_KIRO_BINARY:path.join(base,"absent.exe"), PSExecutionPolicyPreference:"Restricted",
  GIT_ALLOW_PROTOCOL:"file", GIT_CONFIG_GLOBAL:"NUL", GIT_CONFIG_NOSYSTEM:"1", GIT_TERMINAL_PROMPT:"0",
});
const options = {env, windowsHide:true, timeout:120000};
const git = (...args) => exec("git",args,{...options,cwd:origin});
async function json(binary,...args) {
  const {stdout} = await exec(binary,[...args,"--json"],{...options,cwd:root})
    .catch(error => { throw Error(error.stdout?.trim() || error.message); });
  return JSON.parse(stdout);
}
async function verify(report, mainVersion, hookVersion) {
  const checks = report.hooks.checks;
  assert.deepEqual(checks.map(c=>c.event).sort(),["preToolUse","stop","userPromptSubmit"]);
  assert.ok(checks.every(c=>c.status==="review_required"));
  const {installed} = await json(codex,"plugin","list","--marketplace",market);
  for (const [name,expected] of [["agy",mainVersion],["agy-hooks",hookVersion]]) {
    const entries = installed.filter(p=>p.pluginId===name+"@"+market && p.installed);
    assert.deepEqual(entries.map(p=>p.enabled && p.version),[expected]);
    const file = path.join(home,"plugins/cache",market,name,expected,".codex-plugin/plugin.json");
    const manifest = JSON.parse(await readFile(file,"utf8"));
    assert.deepEqual([manifest.name,manifest.version],[name,expected]);
  }
}

try {
  for (const dir of [origin,home]) await mkdir(dir);
  await git("init","-b","fixture");
  const tag = "refs/tags/v"+old;
  await git("fetch","--no-tags",repo,tag+":"+tag);
  // Keep the new origin's index empty. The candidate contains only this build.
  await git("reset","--soft",tag);
  await git("clone","--no-local","--single-branch","--branch","v"+old,origin,root);
  for (const name of [".agents","desktop-prompts","desktop-skills","plugins","scripts","package.json","test","docs/brand",".gitignore"])
    await cp(path.join(repo,name),path.join(origin,name),{recursive:true});
  await git("add",".");
  await git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-m","Candidate");
  await git("tag","v"+version);

  // Bootstrap only. Both update attempts use the unmodified verification path.
  const initial = await json(process.execPath,"scripts/install.mjs","--skip-verify");
  assert.ok(initial.ok && initial.version===old);
  await verify(initial,old,initial.hookVersion);
  const check = await json(process.execPath,"scripts/update.mjs","--check");
  assert.deepEqual([check.status,check.installed,check.latest],["available",old,version]);
  for (const [status,previous] of [["updated",old],["current",version]]) {
    const report = await json(process.execPath,"scripts/update.mjs","--expected-version="+version);
    assert.deepEqual([report.status,report.previous,report.installed,report.latest],[status,previous,version,version]);
    await verify(report,version,hooks.version);
    console.log(previous,"->",version,status,"with restricted PowerShell and three unreviewed hooks");
    if (status === "updated") {
      // A real installation defect must still fail and expose fresh state.
      const page = path.join(home,"plugins/cache",market,"agy",version,"ui.html");
      const original = await readFile(page);
      await writeFile(page,"fixture: incomplete page");
      await assert.rejects(exec(process.execPath,["scripts/update.mjs","--json"],{...options,cwd:root}), error => {
        const failure = JSON.parse(error.stdout);
        assert.deepEqual([error.code,failure.status,failure.installed],[1,"error",version]);
        assert.match(failure.message,/verify-install.*主插件缓存/);
        assert.ok(!failure.message.includes(base));
        assert.equal(failure.hooks.checks.length,3);
        return true;
      });
      assert.equal(await readFile(page,"utf8"),"fixture: incomplete page");
      await writeFile(page,original);
      console.log("Damaged cache rejected without an overwrite, registered version and hooks returned");
    }
  }
} finally {
  const dir = await realpath(base);
  if (path.dirname(dir)===temp && /^relay-update-[a-zA-Z0-9]{6}$/.test(path.basename(dir)))
    await rm(dir,{recursive:true,force:true,maxRetries:5});
}
