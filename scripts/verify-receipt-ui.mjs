// Read the actual MCP resource. The browser host and clipboard use synthetic
// data only. No task, model call, desktop clipboard write, or trust changes.
import assert from "node:assert/strict";
import {mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {randomBytes} from "node:crypto";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {Rpc} from "../plugins/agy/lib/process.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(repo, "local_dev_work");
await mkdir(output, {recursive:true});
const lab = await mkdtemp(path.join(output, "receipt-ui-"));
const rpc = new Rpc(process.execPath, [path.join(repo, "plugins/agy/server.mjs")], lab);
let html,frontdesk;
try {
  await rpc.request("initialize", {clientInfo:{name:"probe-receipt-ui"}});
  const result = await rpc.request("resources/read", {uri:"ui://codex-agy/main.html"});
  html = result.contents[0].text;
  frontdesk = (await rpc.request("resources/read", {uri:"ui://codex-agy/frontdesk.html"})).contents[0].text;
} finally { await rpc.close(); }

async function exercise() {
  const frame = document.querySelector("iframe");
  const post = data => frame.contentWindow.postMessage({jsonrpc:"2.0", ...data}, "*");
  const notify = structuredContent => post({method:"ui/notifications/tool-result", params:{structuredContent}});
  const receipt = "a".repeat(48);
  const text = "原文\n\n<img src=x onerror=alert(1)>\n**答复**  \n";
  const diagnostic = {version:"0.9.0", readerVersion:"0.9.1", stage:"验收", reason:"媒体超限",
    effects:"有写入记录", requests:1, repairs:0, recoveries:1, batches:2, cacheReads:3, waits:0,
    private:"PRIVATE", id:receipt};
  const record = {kind:"message", text, diagnostic, failure:"AGY_MEDIA_LIMIT", gaps:["AGY_EXACT_TEXT"]};
  const quota = {kind:"quota", providers:[{name:"agy",buckets:[{label:"时段",remaining:70}]}],
    kiro:{scope:"thread",credits:0.713,turnCredits:0.0123,incomplete:true,model:"example"},
    checkedAt:Date.now(), latestReceipt:"b".repeat(48)};
  const calls = [], copies = [], messages=[];
  let scenario = "ready", late, invalid = false, rejectClipboard = false;
  const check = (ok, name) => { if (!ok) throw Error(name); };
  const find = selector => frame.contentDocument.querySelector(selector);
  const button = text => [...frame.contentDocument.querySelectorAll("button")].find(b=>b.textContent===text);
  const toggle = () => find("button[aria-controls=receipt]").click();
  async function waitFor(test, name) {
    for (let i=0; i<100; i++) {
      if (test()) return;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    throw Error("timeout " + name);
  }
  addEventListener("message", e=>{
    if (e.source !== frame.contentWindow) return;
    const {id, method, params} = e.data;
    const respond = structuredContent => post({id,result:{structuredContent}});
    if (method==="ui/initialize") {
      Object.defineProperty(frame.contentWindow.navigator, "clipboard", {value:{writeText:async s=>{
        if (rejectClipboard) throw Error("denied");
        copies.push(s);
      }}});
      post({id,result:{protocolVersion:"2026-01-26"}});
    } else if (method==="ui/notifications/initialized") {
      if (scenario!=="frontdesk") notify(quota);
    } else if (method==="ui/message" && scenario==="frontdesk") {
      messages.push(params.content[0].text);
      respond({});
    }
    else if (method==="tools/call") {
      calls.push(params.name);
      if (scenario==="frontdesk" && params.name==="relay_status") {
        respond({bound:true,active:false,provider:"crew",selection:{provider:"kiro",active:true,model:"auto"},
          kiro:params.arguments.refresh ? {models:[{id:"auto",context:200000,multiplier:1},{id:"another"}]} : undefined});
      } else if (params.name==="agy_status") {
        if (!params.arguments.refresh) invalid=true;
        respond({bound:true, latestReceipt:scenario==="empty"?null:receipt});
      } else if (params.name==="agy_message") {
        if (JSON.stringify(params.arguments)!==JSON.stringify({receipt})) invalid=true;
        if (scenario==="denied") post({id,error:{message:"PRIVATE"}});
        else if (scenario==="late") late=()=>respond(record);
        else respond(record);
      } else if (params.name==="agy_quota") respond(quota);
      else invalid=true;
    } else invalid=true;
  });
  try {
    frame.srcdoc=window.page;
    await waitFor(()=>button("查看本聊天最近回执"), "quota");
    check(!calls.length && !copies.length, "passive read");
    check(find("main").textContent.includes("Kiro · 本聊天计量") && find("main").textContent.includes("0.0123 点") &&
      find("main").textContent.includes("部分记录缺失") && find("a").href==="https://app.kiro.dev/account/usage" &&
      frame.contentDocument.querySelectorAll("progress").length===1,"local Kiro credits");
    toggle();
    await waitFor(()=>button("复制原文"), "receipt");
    check(find("pre").textContent===text && !find("img") && !copies.length, "literal text");
    check(!find("main").textContent.includes("AGY_"), "internal flag");
    button("复制原文").click();
    button("复制脱敏诊断").click();
    check(copies[0]===text && copies[1].includes("媒体超限") && copies[1].includes("0.9.1") &&
      !/PRIVATE|原文|img/.test(copies[1]) && !copies[1].includes(receipt), "copy isolation");
    rejectClipboard=true;
    button("复制脱敏诊断").click();
    await waitFor(()=>find("details").open, "manual copy");
    check(frame.contentWindow.getSelection().toString()===copies[1], "copy fallback");
    toggle();
    check(!find("pre"), "collapse");
    scenario="empty";
    toggle();
    await waitFor(()=>find("#receipt").textContent.includes("还没有"), "empty");
    toggle();
    scenario="denied";
    toggle();
    await waitFor(()=>find("#receipt").textContent.includes("无法读取"), "denial");
    check(!find("main").textContent.includes("PRIVATE"),"error leak");
    toggle();
    scenario="late";
    toggle();
    await waitFor(()=>late, "pending");
    button("刷新").click();
    await waitFor(()=>button("查看本聊天最近回执"), "refresh");
    late();
    await new Promise(resolve=>setTimeout(resolve,30));
    check(!find("pre") && find("progress").value===70, "stale receipt");
    notify({kind:"message", text, diagnostic:null});
    await waitFor(()=>button("复制原文"), "legacy receipt");
    check(!button("复制脱敏诊断") && copies.length===2, "legacy diagnostics");
    check(!invalid && calls.join(" ")===
      "agy_status agy_message agy_status agy_status agy_message agy_status agy_message agy_quota", "tool scope");
    scenario="frontdesk";
    frame.srcdoc=window.frontdesk;
    await waitFor(()=>button("退出 Kiro 模式") && !button("退出 Kiro 模式").hidden, "saved selection");
    check(find("#provider").value==="kiro" && !messages.length,"no implicit activation");
    button("读取可用模型").click();
    await waitFor(()=>!find("#models").hidden,"model list");
    check(find("#model").options[0].text.includes("200,000") && find("#model").options[0].text.includes("1×"),"model metadata");
    find("#model").value="another";
    find("#choose").click();
    await waitFor(()=>!find("#choose").disabled, "model submitted");
    find("#provider").value="kiro review";
    find("#provider").dispatchEvent(new Event("change"));
    find("#task").value="核对差异";
    find("#task").dispatchEvent(new Event("input"));
    button("发送给 Kiro").click();
    await waitFor(()=>!find("#task").value,"one-time review");
    button("退出 Kiro 模式").click();
    await waitFor(()=>messages.length===3,"exit");
    check(messages.join("|")==="/kiro model another|/kiro review 核对差异|/kiro off","command selection");
    await fetch(location.pathname, {method:"POST",body:"passed"});
  } catch (error) {
    await fetch(location.pathname, {method:"POST",body:error.message});
  }
}
const page='<!doctype html><meta charset="utf-8"><iframe title="fixture"></iframe><script>window.page='+
  JSON.stringify(html).replaceAll("<","\\u003c")+';window.frontdesk='+
  JSON.stringify(frontdesk).replaceAll("<","\\u003c")+';('+exercise.toString()+')();</script>';
const route="/"+randomBytes(16).toString("hex");
const verdict=Promise.withResolvers();
const host=()=> "127.0.0.1:"+server.address().port;
const server=createServer(async (req,res)=>{
  if (req.headers.host!==host() || req.url!==route) return res.writeHead(404).end();
  if (req.method==="GET") return res.writeHead(200,{"Content-Type":"text/html;charset=utf-8","Cache-Control":"no-store"}).end(page);
  if (req.method!=="POST" || req.headers.origin!=="http://"+host()) return res.writeHead(403).end();
  let body="";
  for await (const data of req) {
    body+=data;
    if (body.length>500) return res.writeHead(413).end();
  }
  res.writeHead(204).end();
  verdict.resolve(body);
});
const browser=process.env.CODEX_AGY_TEST_BROWSER || path.join(process.env["ProgramFiles(x86)"],"Microsoft/Edge/Application/msedge.exe");
await new Promise((resolve,reject)=>{server.on("error",reject);server.listen(0,"127.0.0.1",resolve);});
const child=spawn(browser,["--headless=new","--disable-gpu","--disable-extensions","--disable-background-networking",
  "--no-first-run","--user-data-dir="+path.join(lab,"profile"),"http://"+host()+route], {windowsHide:true,stdio:"ignore"});
const timer=setTimeout(()=>verdict.reject(Error("Browser timeout")),30000);
try {
  child.once("error",verdict.reject);
  const result=await verdict.promise;
  await writeFile(path.join(lab,"verdict.txt"),result);
  assert.equal(result,"passed");
  console.log("Receipt and frontdesk panels passed. Exact text, diagnostics, quota refresh, local credits, model selection, review and exit.");
} finally {
  clearTimeout(timer);
  child.kill();
  server.close();
  server.closeAllConnections();
}
