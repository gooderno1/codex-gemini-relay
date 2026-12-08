import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { openCodex } from "../plugins/agy/lib/process.mjs";

// Render the installed MCP resource in an isolated browser. The fixture receives synthetic messages only.
const out = process.argv[2];
if (!out) throw new Error("指定本机验收 JSON 的保存路径");
const rpc = await openCodex(process.cwd());
let html;
try {
  const {thread} = await rpc.request("thread/start", {cwd:process.cwd(), ephemeral:true});
  const page = await rpc.request("mcpServer/resource/read", {
    threadId:thread.id, server:"agy-local", uri:"ui://codex-agy/frontdesk.html",
  });
  const resource = (page.result ?? page).contents[0];
  assert.equal(resource._meta["openai/ui"].preferredDisplayMode, "fullscreen");
  html = resource.text;
} finally { await rpc.close(); }

async function exercise() {
  const frame = document.querySelector("iframe");
  const result = document.querySelector("output");
  const calls = [];
  let initialized = false;
  const reply = (message) => frame.contentWindow.postMessage({jsonrpc:"2.0", ...message}, "*");
  window.addEventListener("message", e => {
    if (e.source !== frame.contentWindow) return;
    const {method, id, params} = e.data;
    if (method === "ui/initialize") {
      reply({id, result:{protocolVersion:"2026-01-26", hostCapabilities:{message:{text:{}}}}});
    } else if (method === "ui/notifications/initialized") {
      initialized = true;
      reply({method:"ui/notifications/tool-result", params:{structuredContent:{kind:"frontdesk",active:true}}});
    } else if (method === "ui/message") {
      calls.push(params);
      if (calls.length === 2) reply({id,error:{code:-1,message:"fixture declined"}});
      else reply({id,result:{}});
    } else if (method === "tools/call") reply({id,result:{structuredContent:{active:true}}});
  });
  const waitFor = async (predicate) => {
    for (let i=0;i<320;i++) {
      if (predicate()) return;
      await new Promise(r=>setTimeout(r,15));
    }
    throw new Error("组件未出现预期状态");
  };
  try {
    frame.srcdoc = window.fixturePage;
    const el = selector => frame.contentDocument.querySelector(selector);
    await waitFor(()=>initialized && el("#mode")?.textContent.includes("已开启"));
    const initiallyQuiet = calls.length === 0 && el("[type=submit]").disabled;
    const type = text => { el("#task").value=text; el("#task").dispatchEvent(new Event("input")); };
    const original = "请原样回复以下校验码\n" + window.fixtureMarker;
    type(original);
    el("[type=submit]").click(); el("[type=submit]").click();
    await waitFor(()=>el("#feedback").textContent.includes("已送到"));
    const first = calls[0], message = first.content[0].text;
    const sentExactly = calls.length===1 && message==="/agy "+original && first.role==="user" &&
      first._meta["openai/message"].target==="active" && first._meta["openai/message"].send===true && el("#task").value==="";
    type("保留草稿");
    el("[type=submit]").click();
    await waitFor(()=>el("#feedback").textContent.includes("尚未收到"));
    const draftKept = el("#task").value==="保留草稿";
    el("#exit").click();
    await waitFor(()=>el("#feedback").textContent.includes("退出请求已送到"));
    result.textContent=JSON.stringify({initialized, initiallyQuiet, sentExactly, draftKept,
      exitSent:calls.length===3 && calls[2].content[0].text==="/agy off",
      commands: [message, calls[2].content[0].text]});
  } catch (error) { result.textContent=JSON.stringify({error:String(error)}); }
  await fetch(location.pathname+"/result", {method:"POST", headers:{"Content-Type":"application/json"}, body:result.textContent});
}
const scratch = await mkdtemp(path.join(path.dirname(path.resolve(out)), "frontdesk-browser-"));
const marker = "PAGE-" + randomBytes(6).toString("hex");
const fixture = '<!doctype html><meta charset="utf-8"><iframe title="agy"></iframe><output></output><script>window.fixturePage='+
  JSON.stringify(html).replaceAll("<","\\u003c")+';window.fixtureMarker='+JSON.stringify(marker)+';('+exercise.toString()+')();</script>';
const route = "/" + randomBytes(16).toString("hex");
let received;
const done = new Promise(resolve => { received = resolve; });
const server = http.createServer(async (req, res) => {
  const host = "127.0.0.1:" + server.address().port;
  if (req.headers.host !== host) { res.writeHead(403).end(); return; }
  if (req.method === "GET" && req.url === route) {
    res.writeHead(200,{"Content-Type":"text/html;charset=utf-8","Cache-Control":"no-store"}).end(fixture);
  } else if (req.method === "POST" && req.url === route+"/result" && req.headers.origin === "http://"+host) {
    let body = "";
    for await (const part of req) {
      body+=part;
      if(body.length>2048) {res.writeHead(413).end();return;}
    }
    try { const value=JSON.parse(body);res.writeHead(204).end();received(value); }
    catch { res.writeHead(400).end(); }
  } else res.writeHead(404).end();
});
await new Promise((resolve,reject) => { server.once("error",reject); server.listen(0,"127.0.0.1",resolve); });
const browser = process.env.CODEX_AGY_TEST_BROWSER ||
  path.join(process.env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe");
const child=spawn(browser,["--headless=new","--disable-gpu","--disable-extensions","--disable-background-networking","--no-first-run",
  "--user-data-dir="+path.join(scratch,"profile"),"http://127.0.0.1:"+server.address().port+route],
  {windowsHide:true,stdio:"ignore"});
let timer;
try {
  const result=await Promise.race([done, new Promise((_,reject)=>{
    child.once("error",reject);
    timer=setTimeout(()=>reject(new Error("浏览器未返回任务页验收结果")),30000);
  })]);
  await writeFile(out,JSON.stringify(result,null,2));
  const {commands, ...checks} = result;
  assert.deepEqual(checks,{initialized:true,initiallyQuiet:true,sentExactly:true,draftKept:true,exitSent:true});
  assert.deepEqual(commands,["/agy 请原样回复以下校验码\n"+marker, "/agy off"]);
  console.log(JSON.stringify(checks));
} finally { clearTimeout(timer);child.kill();server.close();server.closeAllConnections(); }
