import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { legacyForwarder, legacyRoots, workerPackage } from "../scripts/native-worker.mjs";
import { selectedTask } from "../plugins/agy/lib/submit.mjs";
import { version } from "../plugins/agy/lib/version.mjs";

test("a worker snapshot survives source changes and retries, including concurrent publication", async () => {
  const base = await mkdtemp(path.join(tmpdir(),"worker-"));
  const source = path.join(base,"plugin"), runtime = path.join(base,"run time");
  await mkdir(path.join(source,"lib"),{recursive:true});
  await writeFile(path.join(source,"server.mjs"),"import './lib/data.mjs';");
  await writeFile(path.join(source,"lib/data.mjs"),"export default 1");
  await writeFile(path.join(source,".mcp.json"),"entry");
  await assert.rejects(workerPackage(source,runtime),{code:"ENOENT"});
  assert.deepEqual(await readdir(base),["plugin"]);
  const [first,second] = await Promise.all([1,2].map(()=>workerPackage(source,runtime,true)));
  assert.equal(first,second);
  assert.deepEqual(await readdir(runtime),[path.basename(first)]);
  await writeFile(path.join(source,".mcp.json"),"another entry");
  assert.equal(await workerPackage(source,runtime),first);
  await writeFile(path.join(source,"lib/data.mjs"),"export default 2");
  const next = await workerPackage(source,runtime,true);
  assert.notEqual(next,first);
  assert.equal(await readFile(path.join(first,"lib/data.mjs"),"utf8"),"export default 1");
  await writeFile(path.join(next,"server.mjs"),"changed");
  await assert.rejects(workerPackage(source,runtime,true),/validation failed/);
  assert.equal(await readFile(path.join(next,"server.mjs"),"utf8"),"changed");
});

test("migration only recognizes legacy bridges for this account and cache, including quoted paths", () => {
  const cache = "C:\\User Space\\缓存\\agy", runtime = "C:\\Local Folder\\runtime";
  const exe = runtime+"\\Relay-"+"a".repeat(24)+".exe", tools = runtime+"\\Tools-"+"b".repeat(24)+".json";
  const line = '"' + exe + '" --mcp "C:\\Program Files\\node.exe" "' + cache+'\\0.8.2" "' + tools + '" scope';
  const lines = [line,line,line.replace("0.8.2","0.8.1"),line.replace("0.8.2","0.7.0"),
    line.replace("scope","other"),line.replace("缓存","other"),line.replace("Relay-","Something-"),
    line.replace("0.8.2","0.8.3"),line.replace("0.8.2","..\\0.8.0"),line.replace("--mcp","--tray"),
    line.replace(tools,"C:\\Other\\Tools-"+"a".repeat(24)+".json"),"",line+" extra"];
  assert.deepEqual(legacyRoots(lines,cache,runtime,"scope"),["0.8.2","0.8.1","0.7.0"].map(v=>cache+"\\"+v));
});

test("legacy recovery creates one worker entry only and never replaces existing files", async () => {
  const base = await mkdtemp(path.join(tmpdir(),"legacy-"));
  const root = path.join(base,"old"), worker = path.join(base,"合成 # worker");
  await mkdir(worker);
  await writeFile(path.join(worker,"server.mjs"),"export const ok = true;");
  await legacyForwarder(root,worker);
  assert.deepEqual(await readdir(root),["server.mjs"]);
  const file = path.join(root,"server.mjs");
  await import(pathToFileURL(file));
  await writeFile(file,"customized");
  await legacyForwarder(root,worker);
  assert.equal(await readFile(file,"utf8"),"customized");
});

test("native skill selection recognizes the original entry and verified upgrades only", async () => {
  const home = await mkdtemp(path.join(tmpdir(),"skill-"));
  const cache = path.join(home,"plugins/cache/codex-agy-local/agy");
  const plugin = path.join(cache,version,"skills/agy/SKILL.md");
  const entry = path.join(cache,"0.8.2/server.mjs");
  const task = file => selectedTask([{type:"text",text:"[$agy]("+file+") hello"}],entry,home);
  assert.equal(task(plugin),"hello");
  assert.equal(task(pathToFileURL(plugin).href),"hello");
  assert.equal(task(plugin.replace("codex-agy-local","unrelated")),null);
  assert.equal(task(path.join(cache,"0.8.2/skills/agy/SKILL.md")),"hello");
  assert.equal(task(path.join(cache,"0.8.1/skills/agy/SKILL.md")),null);
  const future = path.join(cache,"7.2.1"), skill = path.join(future,"skills/agy/SKILL.md");
  await mkdir(path.join(future,".codex-plugin"),{recursive:true});
  const manifest = path.join(future,".codex-plugin/plugin.json");
  await writeFile(manifest,JSON.stringify({name:"foreign",version:"7.2.1"}));
  assert.equal(task(skill),null);
  await writeFile(manifest,JSON.stringify({name:"agy",version:"7.2.1"}));
  assert.equal(task(skill),"hello");
  assert.equal(selectedTask([{type:"text",text:"/agyoff"}],entry,home),"off");
});
