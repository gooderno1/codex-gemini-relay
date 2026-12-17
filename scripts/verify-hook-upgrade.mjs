// Disposable profile without a login. Only read Codex's hook keys, hashes and
// decisions. No trust writes, model calls, or changes to the user's plugins.
import assert from "node:assert/strict";
import { appendFile, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { executable, exec, openCodex } from "../plugins/agy/lib/process.mjs";
import { hookPluginId } from "../plugins/agy/lib/routing.mjs";
import { enabledSkill } from "../plugins/agy-hooks/hook.mjs";

const repo = fileURLToPath(new URL("../",import.meta.url));
const base = await mkdtemp(path.join(os.tmpdir(),"relay-upgrade-"));
const market = "codex-agy-local", main = "agy@" + market;
const root = path.join(base,"Relay checkout"), home = path.join(base,".codex");
const codex = executable("codex");
for (const dir of [home,root]) await mkdir(dir);
for (const name of ["plugins","scripts","desktop-prompts","desktop-skills",".agents","package.json"])
  await cp(path.join(repo,name),path.join(root,name),{recursive:true});
Object.assign(process.env,{HOME:base, USERPROFILE:base, CODEX_HOME:home, LOCALAPPDATA:path.join(base,"local"),
  CODEX_AGY_DATA:path.join(base,"state"), CODEX_AGY_QUOTA_WORKER:"1", CODEX_AGY_CODEX_BINARY:codex,
  CODEX_AGY_BINARY:process.execPath, APPDATA:path.join(base,"roaming")});
for (const name of ["OPENAI_API_KEY","CODEX_API_KEY","GEMINI_API_KEY","GOOGLE_API_KEY","GOOGLE_GENAI_USE_VERTEXAI",
  "CODEX_THREAD_ID","CODEX_AGY_SESSION_ID","PLUGIN_ROOT","PLUGIN_DATA"]) delete process.env[name];
const options = {cwd:root,windowsHide:true,timeout:240000};
const cli = (...args) => exec(codex,["plugin",...args],options);
const read = async name => JSON.parse(await readFile(path.join(root,name),"utf8"));
const write = (name,value) => writeFile(path.join(root,name),JSON.stringify(value,null,2)+"\n");
async function install() {
  const {stdout} = await exec(process.execPath,["scripts/install.mjs","--json","--skip-verify"],options);
  const report = JSON.parse(stdout);
  assert.ok(report.ok);
  assert.equal(report.hooks.checks.length,3);
  assert.ok(report.hooks.checks.every(c=>c.status==="review_required"));
  return report.steps.filter(s=>s.status==="completed" && s.id.startsWith("install-")).map(s=>s.id);
}
async function identity(expected) {
  const rpc=await openCodex(root);
  try {
    const {data:[entry]} = await rpc.request("hooks/list",{cwds:[root]});
    assert.ok(!entry.errors?.length);
    const hooks=entry.hooks.filter(h=>[main,hookPluginId].includes(h.pluginId));
    assert.deepEqual(hooks.map(h=>h.eventName).sort(),["preToolUse","stop","userPromptSubmit"]);
    assert.ok(hooks.every(h=>h.pluginId===expected && h.enabled && h.trustStatus==="untrusted" && h.currentHash && h.key));
    return Object.fromEntries(hooks.map(h=>[h.key,h.currentHash]));
  } finally { await rpc.close(); }
}

// Reproduce a legacy marketplace with hooks bundled in the main package.
const catalog = ".agents/plugins/marketplace.json", manifest = await read(catalog);
const legacy = path.join(root,"plugins","legacy");
await mkdir(path.join(legacy,".codex-plugin"),{recursive:true});
await write("plugins/legacy/.codex-plugin/plugin.json",{name:"agy",version:"0.7.2"});
await cp(path.join(root,"plugins/agy-hooks/hooks"),path.join(legacy,"hooks"),{recursive:true});
await writeFile(path.join(legacy,"hook.mjs"),"export function runHook(){}\n");
const previous=structuredClone(manifest);
previous.plugins=previous.plugins.filter(p=>p.name==="agy");
previous.plugins[0].source.path="./plugins/legacy";
await write(catalog,previous);
await cli("marketplace","add",root);
await cli("add",main,"--json");
await identity(main);
await write(catalog,manifest);
const migration=await install();
assert.ok(migration.includes("install-plugin") && migration.includes("install-hook-plugin"));
const baseline=await identity(hookPluginId);
assert.deepEqual(await install(),[]);
assert.deepEqual(await identity(hookPluginId),baseline);
console.log("Migration and retry: exactly three unreviewed hooks from one companion");

// A new main version modifies its manifest, Windows entry and an app page.
const bump = v => v.replace(/\d+$/,n=>String(Number(n)+1));
const old=(await read("package.json")).version;
for (const name of ["package.json","plugins/agy/.codex-plugin/plugin.json","plugins/agy/.mcp.json"]) {
  const file=path.join(root,name);
  await writeFile(file,(await readFile(file,"utf8")).replaceAll(old,bump(old)));
}
await appendFile(path.join(root,"plugins/agy/ui.html"),"\n<!-- new page -->\n");
assert.deepEqual(await install(),["install-plugin"]);
assert.deepEqual(await identity(hookPluginId),baseline);
assert.equal(await enabledSkill(root),path.join(home,"plugins/cache",market,"agy",bump(old),"skills/agy/SKILL.md"));
console.log("Main upgrade: only agy installed, all three hook keys and hashes unchanged");

// A different implementation must change every companion content hash.
const name="plugins/agy-hooks/.codex-plugin/plugin.json", hook=await read(name);
await appendFile(path.join(root,"plugins/agy-hooks/hook.mjs"),"\n// changed hook build\n");
await write(name,{...hook,version:bump(hook.version)});
assert.deepEqual(await install(),["install-hook-plugin"]);
const changed=await identity(hookPluginId);
for (const key of Object.keys(baseline)) assert.ok(changed[key] && changed[key]!==baseline[key]);
console.log("Hooks upgrade: same keys, all three hashes changed, no trust granted");
assert.equal(process.env.CODEX_HOME,home);
await cli("remove",main);
assert.equal(await enabledSkill(root),null);
console.log("Main removed: the companion no longer handles submissions");
