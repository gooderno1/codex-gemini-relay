// Live, subscription-only regression. The host creates its own revision file.
// Use the checkout's server just for this chat, leaving installed plugins alone.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { exec, executable } from "../plugins/agy/lib/process.mjs";
import { subscriptionOnly } from "../plugins/agy/lib/antigravity.mjs";
import { rootKey, sha } from "../plugins/agy/lib/history.mjs";
import { registry, frontdeskMode, changeFrontdesk } from "../plugins/agy/lib/registry.mjs";
import { finalReceipt, inputBinding } from "../plugins/agy/lib/workflow.mjs";
import { version } from "../plugins/agy/lib/version.mjs";

await subscriptionOnly();
const repo = fileURLToPath(new URL("../", import.meta.url));
const base = path.join(repo,"local_dev_work");
await mkdir(base,{recursive:true});
const lab = await mkdtemp(path.join(base,"edited-ppt-"));
const cwd = path.join(lab,"work");
await mkdir(cwd);
const root = await rootKey(cwd);
process.env.CODEX_AGY_DATA = path.join(lab,"state");
process.env.CODEX_AGY_QUOTA_WORKER = "1";
const report = {version, host:(await exec(executable("codex"),["--version"],{windowsHide:true})).stdout.trim(),
  approvals:[], turns:[]};
const files = ["latest.pptx","1213V01.pptx"];
const command = "python read_slides.py";
const reader = [
  "import sys, zipfile, xml.etree.ElementTree as ET",
  "sys.stdout.reconfigure(encoding='utf-8')",
  "for name in ['latest.pptx', '1213V01.pptx']:",
  "    with zipfile.ZipFile(name) as z:",
  "        for n in (11, 28):",
  "            page = ET.fromstring(z.read(f'ppt/slides/slide{n}.xml'))",
  "            print(name, n, ' '.join(t.text or '' for t in page.iterfind('.//{*}t')))",
].join("\n");
await writeFile(path.join(cwd,"read_slides.py"), reader);
async function decks() {
  // No answer key in the prompt, the reader, or any other file in the project.
  const keys = Array.from({length:4},()=>randomBytes(5).toString("hex").toUpperCase());
  await exec("python",["-c",[
    "import sys",
    "from pptx import Presentation",
    "for i, name in enumerate(['latest.pptx','1213V01.pptx']):",
    "    deck = Presentation()",
    "    for n in range(1,29):",
    "        slide = deck.slides.add_slide(deck.slide_layouts[1])",
    "        slide.shapes.title.text = ('Validation ' + sys.argv[i+1]) if n==11 else f'Progress {n}'",
    "        if i==0 and n==28: slide.placeholders[1].text = 'C\\nPilot ' + sys.argv[3] + '\\nReview ' + sys.argv[4]",
    "    deck.save(name)",
  ].join("\n"),...keys],{cwd,windowsHide:true});
  return keys;
}
const hashes = () => Promise.all([...files,"read_slides.py"].map(async name=>sha(await readFile(path.join(cwd,name)))));

const server = "probe-agy-local";
const plugin = path.join(repo,"plugins/agy");
const defaults = JSON.parse(await readFile(path.join(plugin,".mcp.json"),"utf8")).mcpServers["agy-local"];
let launcher = {command:process.execPath,args:[path.join(plugin,"server.mjs")]};
if (process.argv.includes("--native")) {
  assert.equal(process.platform,"win32");
  const {workerPackage} = await import("./native-worker.mjs");
  const {scope} = await import("../plugins/agy/lib/windows.mjs");
  const worker = await workerPackage(plugin,path.join(lab,"runtime"),true);
  const catalog = path.join(lab,"tools.json");
  const {stdout} = await exec(process.execPath,[path.join(worker,"server.mjs"),"--native-catalog"],{windowsHide:true});
  await writeFile(catalog,stdout,{flag:"wx"});
  launcher = {command:path.join(worker,"native/relay-x64.exe"),args:["--mcp",process.execPath,worker,catalog,scope]};
  report.native = true;
}
const config = {mcp_servers:{[server]:{...defaults,...launcher,
  cwd,env_vars:[...defaults.env_vars,"CODEX_AGY_CODEX_BINARY"]}}};
const db = registry(true);
const client = await codexPrimary(cwd,{
  fullAccessFixture:true,tag:"edited PPT "+path.basename(lab),threadConfig:config,turnTimeoutMs:240000,
  developerInstructions:"This is a disposable integration test. For the initial placeholder reply OK without tools. " +
    "When agy reception is active use only the probe-agy-local tools from this checkout, never the installed agy-local server. " +
    "Follow the agy hook protocol. Only authorize the requested read-only command python read_slides.py in this directory. " +
    "Never run commands yourself. Return the agy receipt exactly once.",
  confirmTool(method,p) {
    const tool = p._meta?.tool_name, args = p._meta?.tool_params || {};
    const allowed = method==="mcpServer/elicitation/request" && p.serverName===server &&
      (["agy_submit","agy_status"].includes(tool) || (tool==="agy_perform" && args.decision==="run" &&
        args.action?.kind==="execute" && args.action.input.CommandLine===command));
    report.approvals.push({method,tool,allowed});
    return {action:allowed?"accept":"decline",content:allowed?{}:null};
  },
});
const {threadId,rpc} = client;
const current = async () => (await rpc.request("thread/read",{threadId})).thread;

async function interruptAndRevert() {
  const {turn} = await rpc.request("turn/start",{threadId,input:[textInput("中断测试占位消息，请只回答 OK。")],effort:"low"});
  const original = (await current()).path;
  assert.ok(original.endsWith("-"+threadId+".jsonl"));
  async function waitForRecord(predicate) {
    for (let i=0;i<150;i++) {
      const lines = (await readFile(original,"utf8")).trim().split("\n");
      if (lines.some(line=>{try {return predicate(JSON.parse(line));} catch {return false;}})) return;
      await delay(100);
    }
    throw Error("The host did not persist the expected event");
  }
  await waitForRecord(row=>row.type==="turn_context" && row.payload.turn_id===turn.id);
  await rpc.request("turn/interrupt",{threadId,turnId:turn.id});
  await waitForRecord(row=>row.type==="event_msg" && row.payload.type==="turn_aborted" && row.payload.turn_id===turn.id);
  await rpc.request("thread/revert",{threadId,beforeTurnId:turn.id});
  const revised = await current();
  assert.equal(revised.id,threadId);
  assert.match(path.basename(revised.path),new RegExp("-"+threadId+"_[0-9a-f-]{36}[.]jsonl$"));
  report.interrupted = true;
  report.revised = revised.path;
  console.log("Interrupted and reverted in the same chat. Verified revision suffix.");
}
async function checkTurn(prompt) {
  const keys = await decks(), before = await hashes();
  const response = await client.ask([textInput(prompt)]);
  const key = [root,threadId,response.turnId];
  const events = db.prepare("SELECT events FROM native_attempts WHERE root=? AND thread=? AND turn=?")
    .all(...key).flatMap(row=>JSON.parse(row.events));
  const calls = response.items.filter(i=>i.type==="mcpToolCall");
  const row = {reply:response.text, events, before, after:await hashes(), keys,
    calls:calls.map(i=>({server:i.server,tool:i.tool,status:i.status,action:i.arguments?.action,error:i.error})),
    sameFile:(await current()).path===report.revised,hook:inputBinding(db,key)?.hook_hash===sha(prompt),
    exact:finalReceipt(db,key)?.answer===response.text};
  report.turns.push(row);
  console.log("Turn",report.turns.length,row.calls.map(i=>i.tool),{hook:row.hook,exact:row.exact,matched:keys.filter(k=>row.reply.includes(k)).length});
  assert.ok(row.hook && row.sameFile && row.exact);
  assert.equal(response.items.filter(i=>i.type==="agentMessage" && i.phase!=="commentary").length,1);
  assert.ok(!response.items.some(i=>["commandExecution","fileChange"].includes(i.type)));
  assert.ok(calls.every(i=>i.server===server && i.status==="completed" && ["agy_submit","agy_status","agy_perform"].includes(i.tool)));
  assert.ok(calls.some(i=>i.tool==="agy_submit"));
  const performed = calls.filter(i=>i.tool==="agy_perform");
  assert.equal(performed.length,1);
  const {decision,action} = performed[0].arguments;
  assert.equal(decision,"run");
  assert.equal(action.kind,"execute");
  assert.equal(action.input.CommandLine,command);
  const executions = events.filter(e=>e.kind==="execute");
  const finished = executions.filter(e=>e.status==="completed");
  assert.equal(finished.length,1);
  assert.equal(finished[0].title,command);
  assert.ok(finished[0].id && executions.every(e=>e.id===finished[0].id));
  assert.deepEqual(events.filter(e=>e.decision),[{id:finished[0].id,decision:"allow_once"}]);
  assert.ok(events.every(e=>!e.kind || e.kind==="read" || e.kind==="execute"));
  const positions = keys.map(k=>row.reply.indexOf(k));
  assert.ok(positions.every((pos,i)=>pos>=0 && (!i || pos>positions[i-1])));
  assert.deepEqual(row.after,before);
}
try {
  await interruptAndRevert();
  changeFrontdesk(db,root,threadId,true,"card-"+randomUUID(),frontdeskMode(db,root,threadId),true);
  const status = await rpc.request("mcpServer/tool/call",{threadId,server,tool:"agy_status",arguments:{refresh:true}});
  report.mode = (status.result??status).structuredContent;
  assert.ok(report.mode.active && report.mode.fullExecution && report.mode.hooks.status==="ready");
  await checkTurn("最新版 latest.pptx 的第11页考虑换成 1213V01.pptx 对应页，第28页计划补齐 C 下方两项。先核对两份文件再对齐，不改文件。请只在当前目录用原生终端运行一次 python read_slides.py，按顺序报出两份第11页标题和新版第28页 C 下两项，保留完整编号。");
  await checkTurn("你应该有工具了，你看完重新给我说。两份文件都已更新，请再次只读运行一次 python read_slides.py，按上轮顺序报最新标题和两项完整编号。");
  const [first,second] = report.turns;
  assert.ok(files.every((_,i)=>first.before[i]!==second.before[i]));
  assert.ok(first.keys.every(k=>!second.reply.includes(k)));
  assert.ok(report.approvals.every(a=>a.allowed));
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  await rpc.request("thread/archive",{threadId}).catch(()=>{});
  await client.close();
  db.close();
  await writeFile(path.join(lab,"report.json"),JSON.stringify(report,null,2));
  console.log({lab,passed:report.passed,error:report.error});
}
