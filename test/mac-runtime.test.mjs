import test from "node:test";
import assert from "node:assert/strict";
import {cp,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath,pathToFileURL} from "node:url";
import {macRuntime} from "../plugins/agy/mac/runtime.mjs";
import {version} from "../plugins/agy/lib/version.mjs";
import {workerPackage} from "../scripts/native-worker.mjs";
import {packageDigest,packageFiles} from "../plugins/agy/lib/worker-route.mjs";
import {Rpc} from "../plugins/agy/lib/process.mjs";

const source=fileURLToPath(new URL("../plugins/agy",import.meta.url));
const next=version.replace(/\d+$/, n=>String(Number(n)+1));

async function profile(t){
  const home=await mkdtemp(path.join(tmpdir(),"relay-mac-worker-"));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}));
  const cache=path.join(home,"plugins/cache/codex-agy-local/agy");
  const runtime=path.join(home,"codex-agy-mac");
  const pointer=path.join(runtime,"worker.json");
  async function install(v) {
    const dir=path.join(cache,v);
    await mkdir(cache,{recursive:true});
    await cp(source,dir,{recursive:true});
    for (const name of [".codex-plugin/plugin.json","ui.html","frontdesk.html",".mcp.json"]) {
      const file=path.join(dir,name);
      await writeFile(file,(await readFile(file,"utf8")).replaceAll(version,v));
    }
    const worker=await workerPackage(dir,path.join(runtime,"runtime"),true);
    const digest=packageDigest(await packageFiles(worker));
    await writeFile(pointer,JSON.stringify({version:v,digest}));
    return {dir,worker};
  }
  return {home,cache,install,pointer};
}

test("Mac keeps the same transport during cache removal and loads both resources after a compatible upgrade",
  {skip:process.platform!=="darwin"},async t=>{
    const {home,install}=await profile(t);
    const {dir}=await install(version);
    const alias=path.join(home,"Profile Alias");
    await symlink(home,alias,"dir");
    const env={...process.env,CODEX_HOME:alias,HOME:home,CODEX_AGY_DATA:path.join(home,"state"),CODEX_AGY_QUOTA_WORKER:"1"};
    const vars=["PLUGIN_ROOT","CODEX_THREAD_ID","CODEX_AGY_SESSION_ID"];
    for (const k of vars) delete env[k];
    // On Node 24.23, replacing process.env does not set a child's environment.
    const rpc=new Rpc(process.execPath,[path.join(dir,"server.mjs")],home,{env});
    t.after(()=>rpc.close());
    const hello=await rpc.request("initialize",{clientInfo:{name:"test-mac"}});
    assert.equal(hello.serverInfo.version,version);
    async function check(v){
      const status=await rpc.request("tools/call",{name:"agy_status",arguments:{}});
      assert.equal(status.structuredContent.workerVersion,v);
      for (const page of ["main","frontdesk"]) {
        const reply=await rpc.request("resources/read",{uri:"ui://codex-agy/"+page+".html"});
        assert.ok(reply.contents[0].text.includes(v));
      }
    }
    await check(version);
    await rm(dir,{recursive:true,force:true});
    await check(version);
    await install(next);
    await check(next);
    const names=(await rpc.request("tools/list")).tools.map(t=>t.name).sort();
    assert.deepEqual(names,[
      "agy_message","agy_open","agy_perform","agy_quota","agy_review","agy_status","agy_submit",
      "relay_open","relay_perform","relay_quota","relay_review","relay_status","relay_submit",
    ]);
  });

test("Mac pins active work, validates the installed snapshot and refuses ambiguous or incompatible paths",async t=>{
  const {home,cache,install,pointer}=await profile(t);
  const entry=pathToFileURL(path.join(cache,version,"server.mjs")).href;
  let busy=false;
  const original={hasLiveNativeCalls:()=>busy};
  assert.equal(macRuntime(entry,version,original,path.join(home,"other")),null);
  await mkdir(path.join(home,"other"));
  assert.equal(macRuntime(entry,version,original,path.join(home,"other")),null);
  const route=macRuntime(entry,version,original,home);
  const {dir}=await install(next);
  const manifest=await readFile(pointer);
  for(const invalid of ["not-json",JSON.stringify({version:"2.0.0",digest:"a".repeat(64)}),
    JSON.stringify({version:next,digest:"../outside"})]){
    await writeFile(pointer,invalid);
    assert.equal(await route.acquire(true),original);
  }
  await writeFile(pointer,manifest);
  const file=path.join(dir,"server.mjs"), saved=await readFile(file);
  await writeFile(file,"// custom");
  assert.equal(await route.acquire(true),original);
  await writeFile(file,saved);
  busy=true; assert.equal(await route.acquire(true),original);
  busy=false; assert.equal(await route.acquire(false),original);
  route.completed({method:"tools/call",params:{name:"agy_submit"}},{structuredContent:{kind:"work",workId:"w"}});
  assert.equal(await route.acquire(true),original);
  route.completed({method:"tools/call",params:{name:"agy_review",arguments:{workId:"w"}}},{structuredContent:{kind:"message"}});
  const replacement=await route.acquire(true);
  assert.notEqual(replacement,original);
  assert.equal((await replacement.catalog()).initialize.serverInfo.version,next);
});
