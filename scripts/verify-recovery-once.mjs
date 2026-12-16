// Real Codex, agy, command permissions and disk. Only the injected ACP responses
// are synthetic. Changes to the transport exist exclusively in a disposable copy.
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {cp,readFile,writeFile,mkdir,mkdtemp} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {codexPrimary,textInput} from "./codex-primary.mjs";
import {subscriptionOnly} from "../plugins/agy/lib/antigravity.mjs";
import {rootKey,sha} from "../plugins/agy/lib/history.mjs";
import {registry,changeFrontdesk,frontdeskMode} from "../plugins/agy/lib/registry.mjs";
import {finalReceipt,inputBinding,flow} from "../plugins/agy/lib/workflow.mjs";
import {version} from "../plugins/agy/lib/version.mjs";

await subscriptionOnly();
const repo=fileURLToPath(new URL("../",import.meta.url)),base=path.join(repo,"local_dev_work");
await mkdir(base,{recursive:true});
const lab=await mkdtemp(path.join(base,"live-once-")),cwd=path.join(lab,"work"),plugin=path.join(lab,"agy");
await mkdir(cwd);
await cp(path.join(repo,"plugins/agy"),plugin,{recursive:true});
process.env.CODEX_AGY_DATA=path.join(lab,"state");
process.env.CODEX_AGY_QUOTA_WORKER="1";
const fault=path.join(lab,"fault"),log=path.join(lab,"effects.log");
const script=path.join(cwd,"append_once.py");
const python='from pathlib import Path\np = Path(__file__).parent / "actions.txt"\nwith p.open("a", encoding="ascii",newline="") as f: f.write("once\\n")\nprint(len(p.read_text(encoding="ascii").splitlines()))\n';
await writeFile(script,python,{flag:"wx"});
const transport=path.join(plugin,"lib/antigravity.mjs");
const src=await readFile(transport,"utf8");
const point='const text = activeMessages.join("");';
const inject=[
  'let text = activeMessages.join("");',
  'const fs=await import("node:fs/promises");',
  'const state=await fs.readFile('+JSON.stringify(fault)+',"utf8");',
  'const marker='+JSON.stringify(log)+';',
  'const once=state && !(await fs.readFile(marker,"utf8").catch(()=>"")).split("\\n").includes(state);',
  'if (nativeFrontdesk && once) {',
  ' if (state!=="before") await fs.access(path.join(cwd,"actions.txt"));',
  ' await fs.appendFile(marker,state+"\\n");',
  ' text=state==="format" ? "已将本轮合成记录追加一次。" : "⚠ agent executor error: generating and executing: resolving message[17] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824";',
  '}'
].join("\n");
assert.ok(src.includes(point));
await writeFile(transport,src.replace(point,()=>inject));
const server="probe-agy-local", command="python append_once.py";
const defaults=JSON.parse(await readFile(path.join(plugin,".mcp.json"),"utf8")).mcpServers["agy-local"];
const db=registry(true),root=await rootKey(cwd);
const report={version,turns:[],approvals:[]};
const threadConfig={mcp_servers:{[server]:{...defaults,command:process.execPath,args:[path.join(plugin,"server.mjs")],cwd,
  env_vars:[...defaults.env_vars,"CODEX_AGY_CODEX_BINARY"]}}};
const client=await codexPrimary(cwd,{tag:"recovery once",fullAccessFixture:true,threadConfig,turnTimeoutMs:240000,
  developerInstructions:"Disposable integration test. Use only probe-agy-local for all agy tools. Never use installed agy-local or run tools directly. For a native request, approve only one python append_once.py command per explicit write turn. Copy the exact ticket and action object with all fields including toolSummary and locations verbatim from agy_submit, without any changes. No other command is allowed. Return the final tool receipt exactly once, including failure text. No extra messages.",
  confirmTool(method,p) {
    const tool=p._meta?.tool_name,args=p._meta?.tool_params;
    const allowed=method==="mcpServer/elicitation/request" && p.serverName===server &&
      (["agy_submit","agy_status"].includes(tool) || (tool==="agy_perform" && args.decision==="run" &&
       args.action?.kind==="execute" && args.action.input.CommandLine===command));
    report.approvals.push({tool,allowed});
    return {action:allowed?"accept":"decline",content:allowed?{}:null};
  }});
const {rpc,threadId}=client;
async function call(tool,args={}){
  const res=await rpc.request("mcpServer/tool/call",{threadId,server,tool,arguments:args});
  return (res.result??res).structuredContent;
}
const contents=()=>readFile(path.join(cwd,"actions.txt"),"utf8").catch(e=>{if(e.code!=="ENOENT")throw e;return ""});
try{
  changeFrontdesk(db,root,threadId,true,"card-"+randomUUID(),frontdeskMode(db,root,threadId),true);
  const status=await call("agy_status",{refresh:true});
  assert.equal(status.workerVersion,version);
  assert.ok(status.active && status.hooks.status==="ready" && status.fullExecution);
  const code=randomBytes(6).toString("hex");
  for(const [name,prompt,total] of [
    ["after","合成验证任务。请只用原生终端在当前目录执行一次 python append_once.py，脚本会追加一行并输出总行数。不要读取或修改脚本，不要调用其他工具，完成后只报告行数。",1],
    ["before","本轮只做文字校验，不运行任何命令，也不要继续之前的工作。只回复校验码 "+code,1],
    ["format","新的独立合成任务。请只用原生终端在当前目录再执行一次 python append_once.py 追加一行，不要读取或修改脚本。只执行这一次，不调用其他工具。完成后只报告行数。",2],
  ]){
    await writeFile(fault,name);
    const answer=await client.ask([textInput(prompt)]);
    const key=[root,threadId,answer.turnId],receipt=finalReceipt(db,key);
    const events=db.prepare("SELECT events FROM native_attempts WHERE root=? AND thread=? AND turn=?").all(...key).flatMap(r=>JSON.parse(r.events));
    const calls=answer.items.filter(i=>i.type==="mcpToolCall"), performed=calls.filter(i=>i.tool==="agy_perform");
    const disk=await contents();
    const row={name,reply:answer.text,events,tools:calls.map(i=>[i.tool,i.status,i.error]),lines:disk.trim().split("\n").length,
      exact:answer.text===receipt?.answer,finals:answer.items.filter(i=>i.type==="agentMessage").length};
    report.turns.push(row);
    assert.ok(row.exact && inputBinding(db,key)?.hook_hash===sha(prompt));
    assert.equal(flow(db,key).corrections,0);
    assert.equal(row.finals,1);
    assert.ok(!answer.items.some(i=>["fileChange","commandExecution"].includes(i.type)));
    assert.ok(calls.every(i=>i.server===server && i.status==="completed" && ["agy_status","agy_submit","agy_perform"].includes(i.tool)));
    assert.equal(performed.length,name==="before"?0:1);
    assert.equal(events.filter(e=>e.decision==="allow_once").length,performed.length);
    assert.equal(events.filter(e=>e.kind==="execute"&&e.status==="completed").length,performed.length);
    if(performed.length)assert.equal(performed[0].arguments.action.input.CommandLine,command);
    assert.equal(disk,"once\n".repeat(total));
    assert.equal(await readFile(script,"utf8"),python);
    assert.ok((await readFile(log,"utf8")).split("\n").includes(name));
    const repeated=await call("agy_submit");
    assert.equal(repeated?.text,answer.text);
    const repeatReview=await call("agy_review",{workId:randomUUID(),report:"synthetic cached review",outcome:"blocked"});
    assert.equal(repeatReview?.text,answer.text);
    const copy=await call("agy_message",{receipt:receipt.id});
    row.diagnostic=copy.diagnostic;
    assert.equal(copy.text,answer.text);
    assert.ok(copy.diagnostic.cacheReads>=2);
    assert.equal(await contents(),disk);
    if(name==="after"){
      assert.equal(copy.failure,"AGY_MEDIA_LIMIT");
      assert.match(answer.text,/已有工具记录/);
      assert.equal(copy.diagnostic.recoveries,0);
    } else if(name==="before"){
      assert.equal(answer.text,code);
      assert.equal(copy.diagnostic.recoveries,1);
    } else {
      assert.equal(copy.diagnostic.repairs,1);
      assert.ok(!copy.failure);
      assert.equal(answer.text,"已将本轮合成记录追加一次。");
    }
    console.log({name,lines:row.lines,finals:row.finals,permissions:performed.length,diagnostic:row.diagnostic});
  }
  assert.ok(report.approvals.every(a=>a.allowed));
  report.passed=true;
} catch(e){report.error=e.stack;process.exitCode=1;}
finally{
  report.finalDisk=await contents();
  await rpc.request("thread/archive",{threadId}).catch(()=>{});
  await client.close();db.close();
  await writeFile(path.join(lab,"report.json"),JSON.stringify(report,null,2));
  console.log({lab,passed:report.passed,error:report.error?.split("\n")[0]});
}
