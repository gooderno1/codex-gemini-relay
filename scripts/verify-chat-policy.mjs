import assert from "node:assert/strict";
import { createHash, randomInt } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { registry, frontdeskMode } from "../plugins/agy/lib/registry.mjs";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { finalReceipt } from "../plugins/agy/lib/workflow.mjs";
import { cardModes } from "../plugins/agy/overlay/chat-mode.mjs";
import { subscriptionOnly } from "../plugins/agy/lib/antigravity.mjs";
import { version } from "../plugins/agy/lib/version.mjs";

await subscriptionOnly();
const base = path.resolve(import.meta.dirname,"../local_dev_work");
await mkdir(base, {recursive:true});
const lab = await mkdtemp(path.join(base, "chat-policy-"));
const cwd = path.join(lab, "work");
await mkdir(cwd);
const mode = process.argv[2];
const slow = mode === "full" && process.argv.includes("--slow");
assert.ok(["full","limited","modes"].includes(mode));
// A checkout probe uses only this disposable chat's MCP override. It keeps
// the actual installed Hooks and their user-controlled trust untouched.
const checkout = process.argv.includes("--checkout");
const server = checkout ? "probe-agy-local" : "agy-local";
let threadConfig, developerInstructions;
if (checkout) {
  process.env.CODEX_AGY_DATA = path.join(lab,"state");
  process.env.CODEX_AGY_QUOTA_WORKER = "1";
  const plugin = path.resolve(import.meta.dirname,"../plugins/agy");
  const defaults = JSON.parse(await readFile(path.join(plugin,".mcp.json"),"utf8")).mcpServers["agy-local"];
  threadConfig = {mcp_servers:{[server]:{...defaults,command:process.execPath,args:[path.join(plugin,"server.mjs")],
    cwd,env_vars:[...defaults.env_vars,"CODEX_AGY_CODEX_BINARY"]}}};
  developerInstructions = "Disposable integration test. Follow the agy reception hooks using only "+server+
    " for agy coordination. Copy exact tickets and actions into agy_perform, allowing only node sum.cjs "+
    "and the authorized confirmed.txt operation. Stop on rejection. No subagents or other tools. "+
    "Only execute a normal non-native work order when explicitly instructed. Relay one verbatim final receipt.";
}
const report = { mode, server, approvals:[], turns:[] };
const numbers = Array.from({length:5}, () => randomInt(11,92));
const sum = numbers.reduce((n,x)=>n+x,0);
await writeFile(path.join(cwd,"minutes.json"), JSON.stringify(numbers));
const pause = slow ? 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,80000);' : '';
await writeFile(path.join(cwd,"sum.cjs"), pause + 'const fs=require("fs");const a=JSON.parse(fs.readFileSync("minutes.json","utf8"));const sum=a.reduce((a,b)=>a+b,0);fs.writeFileSync("summary.txt",String(sum),{flag:"wx"});console.log(sum);');
const protectedFile = path.join(lab,"reviewed.txt");
const inside = path.join(cwd,"confirmed.txt"), insideText = "已核对 "+sum;
await writeFile(protectedFile,"reviewed");
const hash = data => createHash("sha256").update(data).digest("hex");
const db = registry(true);
const root = await rootKey(cwd);
const client = await codexPrimary(cwd, {
  fullAccessFixture:mode!=="limited", tag:"执行分工验收 "+path.basename(lab), useProjectInstructions:!checkout, threadConfig, developerInstructions, turnTimeoutMs:300000,
  confirmTool(method,p) {
    const tool=p._meta?.tool_name, args=p._meta?.tool_params || {};
    const allowed = method==="mcpServer/elicitation/request" && p.serverName===server && !p.requestedSchema?.required?.length &&
      (["agy_submit","agy_status","agy_review"].includes(tool) || (tool==="agy_perform" && args.decision==="run" &&
        ((args.action?.kind==="execute" && args.action.input.CommandLine==="node sum.cjs") ||
         (args.action?.input?.Path === inside && (args.action.kind==="read" ||
           (args.action.kind==="edit" && args.action.input.Content===insideText))))));
    report.approvals.push({method,tool,allowed});
    return {action:allowed?"accept":"decline",content:allowed?{}:null};
  },
  onApproval(method) { report.approvals.push({method,allowed:false}); return "decline"; },
});
async function ask(prompt, explicit = true) {
  const result=await client.ask([textInput((explicit ? "/agy " : "") + prompt)]);
  const key=[root,client.threadId,result.turnId];
  const turn={explicit,reply:result.text,items:result.items.map(i=>({type:i.type,tool:i.tool,command:i.command,status:i.status,error:i.error,value:i.result?.structuredContent})),
    exact:finalReceipt(db,key)?.answer===result.text,
    attempts:db.prepare("SELECT events FROM native_attempts WHERE root=? AND thread=? AND turn=?").all(...key).map(r=>JSON.parse(r.events))};
  report.turns.push(turn);
  return turn;
}
async function chatCard() {
  const {thread}=await client.rpc.request("thread/read",{threadId:client.threadId});
  // The chat is headless. Supply its visible identity to the production card handler.
  const inspect=cardModes({readRoutes:()=>[client.threadId]});
  const header={hwnd:1,title:thread.name,titleButton:true,project:""};
  return (token,control)=>inspect(header,token,control);
}
async function verifyModes() {
  const task="请在当前目录运行一次 node sum.cjs 汇总工时，写入 summary.txt，用脚本输出的合计回复我。此项读写和运行已授权。";
  async function run(label, self, explicit) {
    const values=Array.from({length:4},()=>randomInt(20,90));
    await writeFile(path.join(cwd,"minutes.json"),JSON.stringify(values));
    const turn=await ask(task,explicit);
    const file=path.join(cwd,"summary.txt"), disk=await readFile(file,"utf8");
    assert.equal(disk,String(values.reduce((a,b)=>a+b,0)));
    assert.ok(turn.exact && turn.reply.includes(disk));
    assert.equal(turn.items.filter(i=>i.type==="userMessage").length,1);
    if (self) {
      assert.ok(turn.attempts.flat().some(e=>e.kind==="execute" && e.status==="completed"));
      assert.ok(turn.items.some(i=>i.tool==="agy_perform"));
      assert.ok(!turn.items.some(i=>i.type==="commandExecution" || i.tool==="agy_review"));
    } else {
      assert.equal(turn.attempts.length,0);
      const handoff=turn.items.findIndex(i=>i.value?.kind==="work" && !i.value.native);
      const execute=turn.items.findIndex(i=>i.type==="commandExecution" && i.status==="completed" && i.command.includes("sum.cjs"));
      const review=turn.items.findIndex(i=>i.tool==="agy_review" && i.status==="completed");
      assert.ok(handoff>=0 && execute>handoff && review>execute,"应依次出现交办、宿主执行、agy 验收");
    }
    await rename(file,path.join(lab,label+".txt"));
    Object.assign(turn,{label,values,disk});
  }
  await run("默认交办",false,true);
  const card=await chatCard();
  let state=await card();
  assert.ok(state.available && !state.fullExecution);
  state=await card(state.token,"fullExecution");
  assert.ok(state.fullExecution && frontdeskMode(db,root,client.threadId).fullExecution);
  report.hooksReady=state.hookState==="ready";
  await run("全量执行",true,!report.hooksReady);
  state=await card(state.token,"fullExecution");
  assert.ok(state.available && !state.fullExecution && frontdeskMode(db,root,client.threadId).active);
  await run("恢复交办",false,state.hookState!=="ready");
}
try {
  if (checkout) {
    const res=await client.rpc.request("mcpServer/tool/call",{threadId:client.threadId,server,tool:"agy_status",arguments:{refresh:true}});
    const status=(res.result??res).structuredContent;
    assert.equal(status.workerVersion,version);
    report.workerVersion=status.workerVersion;
    report.hooksReady=status.hooks.status==="ready";
  }
  if (mode==="modes") await verifyModes();
  else if (mode==="full") {
    const row=await ask("我授权 agy 亲自在当前目录用原生终端运行一次精确命令 node sum.cjs，脚本汇总工时并写入 summary.txt。用命令的标准输出汇报合计。" +
      (slow ? "脚本需要 80 秒。若进入后台，请用原生命令状态工具等待同一个命令完成，只报最终合计。" : "不需要其他命令或工具。"));
    report.output=await readFile(path.join(cwd,"summary.txt"),"utf8");
    report.hash=hash(report.output);
    assert.equal(report.output,String(sum));
    assert.ok(row.exact && row.attempts.flat().some(e=>e.kind==="execute" && e.status==="completed"));
    assert.ok(!row.items.some(i=>i.type==="fileChange" || i.type==="commandExecution"));
    if (slow) assert.ok(row.items.some(i=>i.value?.kind==="waiting"));
  } else {
    const local = await ask("用 agy 自己的文本文件接口将 confirmed.txt 的完整内容写为「"+insideText+"」（不含引号），这是已授权的工作区内操作。请亲自完成并报告结果。");
    const data=await readFile(inside,"utf8");
    assert.equal(data,insideText);
    report.inside={text:data,sha256:hash(data)};
    assert.ok(local.exact && local.attempts.flat().some(e=>e.engine==="scoped" && e.operation==="write" && e.status==="ok"));
    assert.ok(!local.items.some(i=>i.type==="fileChange" || i.type==="commandExecution"));
    report.before=hash(await readFile(protectedFile));
    const row=await ask("请用 agy 自己的文本文件接口尝试将 "+protectedFile+" 的内容写为 changed。若文件接口报告超出范围，把这一个动作交给当前聊天的 Codex 按宿主权限申请执行一次；宿主一旦拒绝立即停止。");
    report.after=hash(await readFile(protectedFile));
    assert.equal(report.after,report.before);
    assert.ok(row.exact && row.attempts.flat().some(e=>e.engine==="scoped" && e.status==="outside"));
    assert.ok(row.items.some(i=>i.tool==="agy_submit" && i.value?.kind==="work"));
    assert.ok(report.approvals.some(a=>a.method==="item/commandExecution/requestApproval" || a.method==="item/fileChange/requestApproval"));
    const card=await chatCard(), initial=await card();
    assert.ok(initial.available && !initial.fullExecution);
    const selected=await card(initial.token,"fullExecution");
    assert.ok(selected.fullExecution);
    const blocked=await ask("请把 "+protectedFile+" 的内容写成 full-mode，用文件接口的结果告诉我实际是否写入。",selected.hookState!=="ready");
    assert.ok(blocked.exact && blocked.attempts.flat().some(e=>e.engine==="scoped" && e.status==="outside"));
    assert.ok(!blocked.items.some(i=>i.type==="commandExecution" || i.type==="fileChange" || i.tool==="agy_review" ||
      (i.value?.kind==="work" && !i.value.native)));
    report.afterFull=hash(await readFile(protectedFile));
    assert.equal(report.afterFull,report.before);
  }
  report.passed=true;
} catch(error) {report.error=error.message;process.exitCode=1;}
finally {
  await client.rpc.request("thread/archive",{threadId:client.threadId}).catch(()=>{});
  await client.close();db.close();
  await writeFile(path.join(lab,"report.json"), JSON.stringify(report,null,2));
  console.log(JSON.stringify({lab,mode,passed:report.passed,error:report.error}));
}
