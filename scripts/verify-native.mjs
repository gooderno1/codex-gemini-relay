// Uses an isolated marketplace, empty Codex home and synthetic project.
// No messages to a model and no edits to real chat modes or trust settings.
import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {exec, executable, openCodex, Rpc} from "../plugins/agy/lib/process.mjs";
import {version} from "../plugins/agy/lib/version.mjs";
if (process.platform!=="win32") throw Error("Windows only");
const repo=fileURLToPath(new URL("../",import.meta.url));
const out=path.join(repo,"local_dev_work");
const codex=executable("codex");
await mkdir(out,{recursive:true});
const lab=await mkdtemp(path.join(out,"native-test-"));
const cwd=path.join(lab,"合成项目 1"),home=path.join(lab,".codex");
await mkdir(cwd);await mkdir(home);
Object.assign(process.env,{CODEX_HOME:home,USERPROFILE:lab,HOME:lab,LOCALAPPDATA:path.join(lab,"local"),
  CODEX_AGY_CODEX_BINARY:codex,CODEX_AGY_QUOTA_WORKER:"1",CODEX_AGY_DATA:path.join(lab,"data")});
for(const name of ["OPENAI_API_KEY","CODEX_API_KEY","CODEX_THREAD_ID","CODEX_AGY_SESSION_ID"])delete process.env[name];
const invoke=args=>exec(codex,args,{cwd,windowsHide:true,timeout:30000});
await invoke(["plugin","marketplace","add",repo]);
await invoke(["plugin","add","agy@codex-agy-local","--json"]);
await invoke(["plugin","add","agy-hooks@codex-agy-local","--json"]);
const {prepareWindows,nativeStatus}=await import("./install-native.mjs");
await prepareWindows();await prepareWindows();
assert.equal(await nativeStatus(),"ready");
const file=path.join(home,"plugins/cache/codex-agy-local/agy",version,".mcp.json");
const {command,args}=JSON.parse(await readFile(file)).mcpServers["agy-local"];
const rpc=await openCodex(cwd);
try {
  const {thread}=await rpc.request("thread/start",{cwd,ephemeral:true});
  const {data}=await rpc.request("mcpServerStatus/list",{threadId:thread.id,serverName:"agy-local",detail:"full"});
  const server=data.find(s=>s.name==="agy-local");
  assert.equal(server?.runtimeStatus,"connected",server?.toolsError);
  assert.equal(Object.keys(server.tools).length,13);
  assert.ok(server.tools.relay_submit && server.tools.relay_perform);
  const value=await rpc.request("mcpServer/tool/call",{threadId:thread.id,server:"agy-local",tool:"agy_status",arguments:{}});
  assert.equal((value.result??value).structuredContent.active,false);
  console.log("Codex app-server: 13 tools, blank synthetic chat inactive");
}finally{await rpc.close();}
const links=[];
try {
  for(let i=0;i<10;i++)links.push(new Rpc(command,args,cwd));
  const start=Date.now();
  await Promise.all(links.map(async (pipe,i)=>{
    const protocolVersion=["2024-11-05","2025-03-26","2025-06-18","2025-11-25"][i%4];
    const hello=await pipe.request("initialize",{clientInfo:{name:"test-native"},protocolVersion});
    assert.equal(hello.protocolVersion,protocolVersion);
    assert.equal(hello.serverInfo.version,version);
    pipe.send({jsonrpc:"2.0",method:"notifications/initialized"});
    assert.equal((await pipe.request("tools/list",{})).tools.length,13);
    assert.equal((await pipe.request("resources/list",{})).resources.length,2);
    assert.deepEqual(await pipe.request("ping",{}),{});
  }));
  const listed=Date.now();
  console.log("10 native connections ready in", listed-start,"ms");
  const uri="ui://codex-agy/main.html";
  const view=pipe=>pipe.request("resources/read",{uri});
  const check=async pipe=>assert.match((await view(pipe)).contents[0].text,/ui\/initialize/);
  await Promise.all(links.map(check));
  console.log("10 cold resource reads in", Date.now()-listed,"ms");
  await delay(1500);
  const loop=links[0];
  const before=Date.now();
  await check(loop);
  console.log("Cold single resource read in",Date.now()-before,"ms");
  for(const tool of ["agy_status","agy_open"]){
    const value=await loop.request("tools/call",{name:tool,arguments:{}});
    if(tool==="agy_status") assert.equal(value.structuredContent.active,false);
    else assert.match(value.structuredContent.text,/未取得当前聊天标识/);
  }
  for(const tool of ["agy_message","agy_review","agy_perform","agy_submit"])
    await assert.rejects(loop.request("tools/call",{name:tool,arguments:{waitId:"invalid"}}),e=>e.code===-32602);
  await delay(1800);
  const ids=links.map(p=>p.child.pid);
  const ps="@(Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -in "+ids.join(",")+" } | Select-Object -ExpandProperty Name) | ConvertTo-Json -AsArray";
  const children=(await exec("pwsh.exe",["-NoProfile","-Command",ps],{windowsHide:true})).stdout.trim();
  assert.deepEqual(JSON.parse(children||"[]"),[]);
  console.log("10 live connections, all workers stopped");
  if(process.argv[2]) {
    await writeFile(path.join(out,"native-links.json"),JSON.stringify({ids,lab}));
    await delay(Number(process.argv[2])*1000);
  }
  await Promise.all(links.map(check));
  console.log("All connections resumed successfully");
}finally{await Promise.all(links.map(p=>p.close()));}
