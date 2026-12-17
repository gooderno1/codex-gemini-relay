import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cp, mkdir, mkdtemp, readFile, rename, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import test from "node:test";
import {fileURLToPath, pathToFileURL} from "node:url";
import {replacement} from "../plugins/agy/lib/worker-route.mjs";
import {workerPackage} from "../scripts/native-worker.mjs";

// Generate the actual static contract without starting a bridge, UI or model.
const server = fileURLToPath(new URL("../plugins/agy/server.mjs",import.meta.url));
const stock = JSON.parse(execFileSync(process.execPath, ["--no-warnings",server,"--native-catalog"],
  {windowsHide:true,encoding:"utf8",env:{...process.env,CODEX_AGY_QUOTA_WORKER:"1"}}));
const current = "0.8.3", upgrade = "0.8.5";
const digest = bytes => createHash("sha256").update(bytes).digest("hex").slice(0,24);
const entry = dir => pathToFileURL(path.join(dir,"server.mjs")).href;

async function fixture(t, upgradeVersion = upgrade, fromVersion = current) {
  const root = await mkdtemp(path.join(tmpdir(),"worker-route-"));
  t.after(() => rm(root,{recursive:true,force:true,maxRetries:3}));
  const env = {LOCALAPPDATA:path.join(root,"本地 #1"), CODEX_HOME:path.join(root,"profile"),
    CODEX_AGY_SCOPE:"e".repeat(20)};
  const runtime = path.join(env.LOCALAPPDATA,"codex-agy/runtime");
  const cache = path.join(env.CODEX_HOME,"plugins/cache/codex-agy-local/agy");
  const source = path.join(cache,upgradeVersion);
  const manifest = path.join(source,".codex-plugin/plugin.json");
  const config = path.join(source,".mcp.json");
  const executable = Buffer.from("fixture bridge");
  await mkdir(path.dirname(manifest),{recursive:true});
  await mkdir(path.join(source,"native"));
  await writeFile(path.join(source,"native/relay-x64.exe"),executable);
  async function snapshot(version) {
    await writeFile(manifest,JSON.stringify({name:"agy",version}));
    await writeFile(path.join(source,"server.mjs"),"export default "+JSON.stringify(version));
    return workerPackage(source,runtime,true);
  }
  const old = await snapshot(fromVersion);
  const target = await snapshot(upgradeVersion);
  const catalog = upgradeVersion.startsWith("1.1.") ? structuredClone(stock) :
    JSON.parse(await readFile(new URL("./fixtures/catalog-1.0.4.json",import.meta.url),"utf8"));
  catalog.initialize.serverInfo.version = upgradeVersion;
  async function artifact(prefix, extension, bytes) {
    const file = path.join(runtime,prefix+"-"+digest(bytes)+extension);
    await writeFile(file,bytes);
    return file;
  }
  const command = await artifact("Relay",".exe",executable);
  const tools = await artifact("Tools",".json",JSON.stringify(catalog));
  const args = ["--mcp",process.execPath,target,tools,env.CODEX_AGY_SCOPE];
  const configure = (values = args, binary = command) =>
    writeFile(config,JSON.stringify({mcpServers:{"agy-local":{command:binary,args:values}}}));
  await configure();
  const route = (override = {}, version = fromVersion) => replacement(entry(old),version,{...env,...override});
  return {root,cache,source,manifest,config,old,target,tools,catalog,artifact,route,configure,args,command};
}

test("an older bridge routes only to a newer compatible patch in its profile", async t => {
  const {route,target,root} = await fixture(t);
  assert.equal(await route(),entry(target));
  assert.equal(await route({},"0.8.4"),entry(target));
  for (const v of ["0.8.2",upgrade,"0.8.6","0.8.3-dev.1","0.9.0"])
    assert.equal(await route({},v),undefined,v);
  for (const override of [{CODEX_HOME:path.join(root,"other")},{CODEX_AGY_SCOPE:"other"},
    {CODEX_AGY_SCOPE:""},{LOCALAPPDATA:path.join(root,"different runtime")}])
    assert.equal(await route(override),undefined);
});

test("the same validated catalog permits 0.8.3+ to reach 0.9.0 and later 0.9 patches", async t => {
  for (const next of ["0.9.0","0.9.1","0.9.10"]) {
    const {route,target}=await fixture(t,next);
    for (const prev of ["0.8.3","0.8.4","0.8.5","0.8.1000"])
      assert.equal(await route({},prev),entry(target),prev);
    assert.equal(await route({},"0.9.0"),next==="0.9.0" ? undefined : entry(target));
    for (const prev of ["0.8.2","0.8.5-dev.1",next,"0.9.11","0.10.0","1.0.0"])
      assert.equal(await route({},prev),undefined,prev);
  }
  for (const next of ["0.9.00","0.9.1-beta","0.10.0","1.0.0"]) {
    const {route}=await fixture(t,next);
    assert.equal(await route({},"0.8.5"),undefined,next);
  }
});

test("0.9.x connections keep their original worker when the 1.0 installer replaces the cache", async t => {
  for (const previous of ["0.9.0","0.9.1"]) {
    const {route,old,source} = await fixture(t,"1.0.0",previous);
    const server = path.join(old,"server.mjs");
    const original = await readFile(server);
    assert.equal(await route(),undefined);
    assert.deepEqual(await readFile(server),original);
    assert.equal((await import(entry(old))).default,previous);
    await rename(source,source+"-offline");
    assert.equal(await route(),undefined);
    assert.equal((await import(entry(old)+"?restart")).default,previous);
  }
});

test("only 1.1 workers can reach the relay catalog",async t=>{
  const {route,target}=await fixture(t,"1.1.1","1.1.0");
  assert.equal(await route(),entry(target));
  assert.equal(await route({},"1.0.4"),undefined);
  assert.equal(await route({},"0.9.1"),undefined);
});

test("1.0 workers load only newer stable 1.0 patches from the same verified profile", async t => {
  for (const [previous,next] of [["1.0.0","1.0.1"],["1.0.9","1.0.10"]]) {
    const {route,target,old,cache,source,tools} = await fixture(t,next,previous);
    assert.equal(await route(),entry(target));
    assert.equal((await import(await route())).default,next);
    assert.equal(await route({CODEX_AGY_SCOPE:"unrelated"}),undefined);
    for (const v of ["0.9.1",next,"1.0.11","1.0.0-beta","1.1.0","2.0.0"])
      assert.equal(await route({},v),undefined,v);
    // Incompatible neighbors do not make the only eligible patch ambiguous.
    const neighbor = async v => {
      const dir = path.join(cache,v,".codex-plugin");
      await mkdir(dir,{recursive:true});
      await writeFile(path.join(dir,"plugin.json"),JSON.stringify({name:"agy",version:v}));
    };
    for (const v of ["0.9.1","1.1.0","2.0.0"]) await neighbor(v);
    assert.equal(await route(),entry(target));
    const bytes = await readFile(tools);
    await writeFile(tools,Buffer.concat([bytes,Buffer.from(" ")]));
    assert.equal(await route(),undefined);
    await writeFile(tools,bytes);
    assert.equal(await route(),entry(target));
    await neighbor("1.0.12");
    assert.equal(await route(),undefined);
    await rename(source,source+"-offline");
    assert.equal(await route(),undefined);
    assert.equal((await import(entry(old))).default,previous);
  }
  for (const next of ["0.9.9","1.0.0","1.0.01","1.0.2-beta","1.0.9007199254740992","1.1.0","2.0.0"]) {
    const {route} = await fixture(t,next,"1.0.1");
    assert.equal(await route(),undefined,next);
  }
});

test("cache gaps, partial installs and multiple newer versions keep the original worker", async t => {
  const {route,cache,source,manifest,config,configure,target} = await fixture(t);
  await rename(cache,cache+"-offline");
  assert.equal(await route(),undefined);
  await rename(cache+"-offline",cache);
  await writeFile(config,"{");
  assert.equal(await route(),undefined);
  await configure();
  const original = await readFile(manifest);
  await writeFile(manifest,JSON.stringify({name:"other",version:upgrade}));
  assert.equal(await route(),undefined);
  await writeFile(manifest,original);
  assert.equal(await route(),entry(target));
  const sibling = path.join(path.dirname(source),"0.8.6/.codex-plugin");
  await mkdir(sibling,{recursive:true});
  await writeFile(path.join(sibling,"plugin.json"),JSON.stringify({name:"agy",version:"0.8.6"}));
  assert.equal(await route(),undefined);
});

test("routing refuses unexpected launch arguments and valid files outside the runtime", async t => {
  const {root,old,route,args,command,configure} = await fixture(t);
  // On Windows, relative() returns an absolute path when the drives differ.
  const relativeNode = path.relative(process.cwd(),process.execPath);
  for (const changed of [args.with(0,"--tray"),args.with(1,process.execPath+".other"),
    args.with(1,path.isAbsolute(relativeNode) ? path.basename(process.execPath) : relativeNode),
    args.with(2,old),args.with(4,"other"),[...args,"extra"]]) {
    await configure(changed);
    assert.equal(await route(),undefined);
  }
  for (const [index,original] of [[2,args[2]],[3,args[3]],[-1,command]]) {
    const outside = path.join(root,path.basename(original));
    await cp(original,outside,{recursive:true});
    await configure(index < 0 ? args : args.with(index,outside),index < 0 ? outside : command);
    assert.equal(await route(),undefined);
  }
});

test("a catalog must match both the target version and original tool contract even with a valid digest", async t => {
  const {route,args,configure,catalog,artifact} = await fixture(t);
  for (const alter of [c => c.initialize.serverInfo.version = current,
    c => c["tools/list"].tools[0].name = "other"]) {
    const copy = structuredClone(catalog);
    alter(copy);
    const changed = await artifact("Tools",".json",JSON.stringify(copy));
    await configure(args.with(3,changed));
    assert.equal(await route(),undefined);
  }
});

test("modified files cannot be loaded from otherwise matching content-addressed paths", async t => {
  const {route,tools,command,target} = await fixture(t);
  for (const file of [tools,command,path.join(target,"server.mjs"),path.join(target,"native/relay-x64.exe")]) {
    const original = await readFile(file);
    await writeFile(file,Buffer.concat([original,Buffer.from(" ")]));
    assert.equal(await route(),undefined);
    await writeFile(file,original);
    assert.equal(await route(),entry(target));
  }
});

test("an intact replacement bridge must match the executable in the target worker", async t => {
  const {route,configure,args,artifact} = await fixture(t);
  const other = await artifact("Relay",".exe",Buffer.from("another bridge"));
  await configure(args,other);
  assert.equal(await route(),undefined);
});
