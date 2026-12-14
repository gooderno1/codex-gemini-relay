import assert from "node:assert/strict";
import { randomInt, randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { registry, frontdeskMode, changeFrontdesk } from "../plugins/agy/lib/registry.mjs";
import { flow, finalReceipt, inputBinding } from "../plugins/agy/lib/workflow.mjs";
import { hasRoutingHooks, hookPluginId } from "../plugins/agy/lib/routing.mjs";
import { subscriptionOnly } from "../plugins/agy/lib/antigravity.mjs";

// The host supplies these two tools only in this disposable chat. They access two
// fixed files. The host records each invocation, and the model computes the totals.
await subscriptionOnly();
const cwd = await mkdtemp(path.join(tmpdir(),"agy-hours-"));
const evidenceDir = path.resolve("local_dev_work","handoff-" + randomUUID().slice(0,8));
await mkdir(evidenceDir,{recursive:true});
const source = path.join(cwd,"hours.csv"), output = path.join(cwd,"summary.json");
const groups = ["开发","联调","测试"];
const rows = ["开发","联调","测试","开发","测试","联调"].map(group=>[group,randomInt(5,75)]);
const csv = ["项目,分钟",...rows.map(row=>row.join(","))].join("\n")+"\n";
await writeFile(source,csv,{flag:"wx"});
const expected = Object.fromEntries(groups.map(g=>[g,rows.filter(([name])=>name===g).reduce((s,[,n])=>s+n,0)]));
expected["合计"] = rows.reduce((s,[,n])=>s+n,0);
const fields = [...groups,"合计"];
const noArgs = {type:"object",properties:{},additionalProperties:false};
const checks = [];
let sessionAtExecution;
const fixtureTools = [
  {name:"read_hours_csv",description:"读取当前工作目录的真实 hours.csv 工时明细。",inputSchema:noArgs,
    run:async () => {
      checks.push("read input");
      sessionAtExecution = db.prepare("SELECT agy FROM sessions WHERE root=? AND thread=?").get(...key)?.agy;
      return readFile(source,"utf8");
    }},
  {name:"save_hours_summary",description:"把你计算的四个分钟数写入当前工作目录的 summary.json，返回从磁盘读回的内容及 SHA-256。",
    inputSchema:{type:"object",properties:Object.fromEntries(fields.map(f=>[f,{type:"integer",minimum:0}])),required:fields,additionalProperties:false},
    run:async args=>{
      assert.deepEqual(Object.keys(args).sort(),[...fields].sort());
      assert.ok(fields.every(f=>Number.isSafeInteger(args[f]) && args[f]>=0));
      await writeFile(output,JSON.stringify(Object.fromEntries(fields.map(f=>[f,args[f]])),null,2)+"\n");
      const data = await readFile(output);
      checks.push("write and read back output");
      return JSON.stringify({file:"summary.json",content:data.toString(),sha256:createHash("sha256").update(data).digest("hex")});
    }},
];
const approvals = [];
const chat = await codexPrimary(cwd,{tag:"工时汇总隔离验收",useProjectInstructions:true,fixtureTools,turnTimeoutMs:240000,
  confirmTool(method,p) {
    const tool = p._meta?.tool_name, params = p._meta?.tool_params || {};
    const allow = method === "mcpServer/elicitation/request" && p.serverName === "agy-local" &&
      !p.requestedSchema?.required?.length &&
      ((["agy_open","agy_status","agy_submit"].includes(tool) && !Object.keys(params).length) ||
        (tool === "agy_submit" && Object.keys(params).length === 1 && /^[\da-f-]{36}$/i.test(params.waitId)) ||
        (tool === "agy_review" && /^[\da-f-]{36}$/i.test(params.workId) && typeof params.report === "string" &&
        ["completed","blocked"].includes(params.outcome)));
    approvals.push({method,tool,allow});
    return allow ? {action:"accept",content:{}} : {action:"decline",content:null};
  }});
const root=await rootKey(cwd), db=registry(true), key=[root,chat.threadId];
const report={cwd,date:new Date().toISOString(),entry:null,hooks:[],checks,approvals,turns:[],expected};
const save=()=>writeFile(path.join(evidenceDir,"report.json"),JSON.stringify(report,null,2));
const mode=()=>frontdeskMode(db,...key);
async function ask(label, prompt) {
  console.log("开始",label);
  const result=await chat.ask([textInput(prompt)]);
  const k=[...key,result.turnId], receipt=finalReceipt(db,k), state=flow(db,k);
  const itemLog=result.items.map(i=>({type:i.type,tool:i.tool,status:i.status,phase:i.phase,
    result:i.type==="mcpToolCall" ? i.result?.structuredContent : undefined,error:i.error}));
  report.turns.push({label,turn:result.turnId,query:prompt,items:itemLog,phase:state?.phase,workId:state?.work_id,
    response:result.text,receipt:receipt?.answer,exact:!!receipt && result.text===receipt.answer,
    submitHookRecorded:!!inputBinding(db,k)?.hook_hash,
    userMessages:result.items.filter(i=>i.type==="userMessage").length});
  await save();
  console.log(label,itemLog.map(i=>i.tool??i.type).join(" → "));
  return report.turns.at(-1);
}
try {
  const {data}=await chat.rpc.request("hooks/list",{threadId:chat.threadId});
  report.hooks=data.flatMap(d=>d.hooks).filter(h=>h.pluginId===hookPluginId).map(h=>({event:h.eventName,trust:h.trustStatus,enabled:h.enabled}));
  const ready=hasRoutingHooks(data);
  const explicit=process.argv.includes("--explicit");
  if (!explicit && !ready) throw Error("宿主尚未信任完整的 agy 接待 hooks。可用 --explicit 单独验收真实交办。");
  report.entry=explicit?"explicit /agy":"普通消息，使用卡片同一状态写入函数";
  if (!explicit) {
    await ask("先退出接待","/agyoff");
    assert.equal(mode().active,false);
    changeFrontdesk(db,...key,true,"card-"+randomUUID(),mode());
    const short=await ask("重新开启后发短消息","请只回复“收到”。");
    assert.ok(short.exact && short.submitHookRecorded);
  }
  const task="请完成本次工时汇总。用 read_hours_csv 读取 hours.csv，按项目加总分钟并算出合计，再用 save_hours_summary 写入 summary.json 并核对读回值。这两项操作已授权。完成后告诉我各项分钟数和文件名。";
  const job=await ask("工时汇总",explicit?"/agy "+task:task);
  assert.ok(job.exact,"最终文字必须逐字来自同一回合的 agy");
  if (!explicit) assert.ok(job.submitHookRecorded,"普通消息应有真实提交 hook 的登记");
  assert.equal(job.userMessages,1,"当轮只有一次用户提交");
  const tools=job.items.filter(i=>i.tool).map(i=>i.tool);
  for(const name of ["agy_submit","read_hours_csv","save_hours_summary","agy_review"]) assert.ok(tools.includes(name),name);
  assert.ok(tools.indexOf("agy_submit")<tools.indexOf("read_hours_csv"));
  assert.ok(tools.indexOf("read_hours_csv")<tools.indexOf("save_hours_summary"));
  assert.ok(tools.lastIndexOf("save_hours_summary")<tools.lastIndexOf("agy_review"));
  assert.equal(job.items.find(i=>i.tool==="agy_submit").result?.kind,"work");
  assert.equal(job.items.findLast(i=>i.tool==="agy_review").result?.kind,"message");
  const decoded=JSON.parse(await readFile(output,"utf8"));
  assert.deepEqual(decoded,expected);
  assert.ok(fields.every(f=>job.response.includes(String(expected[f]))) && job.response.includes("summary.json"));
  const sessionAfterReview=db.prepare("SELECT agy FROM sessions WHERE root=? AND thread=?").get(...key)?.agy;
  report.sameNativeAgySession=Boolean(sessionAtExecution && sessionAtExecution===sessionAfterReview);
  assert.ok(report.sameNativeAgySession,"验收须续接发出交办的原 agy 会话");
  await writeFile(path.join(evidenceDir,"hours.csv"),csv);
  await writeFile(path.join(evidenceDir,"summary.json"),await readFile(output));
  if (!explicit) {
    const more=await ask("下条普通消息","只回复“已归档”。");
    assert.ok(more.exact);
    await ask("关闭","/agyoff");
    const off=await ask("关闭后","只回复“结束”。");
    assert.equal(off.exact,false);
    assert.ok(!off.items.some(i=>i.tool==="agy_submit"));
  }
  report.passed=true;
} catch (error) {
  report.error=error.message;process.exitCode=1;
} finally {
  if (mode().active) changeFrontdesk(db,...key,false,"card-"+randomUUID(),mode());
  await chat.rpc.request("thread/archive",{threadId:chat.threadId}).catch(()=>{});
  await chat.close();db.close();await save();
  console.log(JSON.stringify({passed:!!report.passed,error:report.error,report:path.join(evidenceDir,"report.json")}));
}
