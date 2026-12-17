import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync,appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { route } from "../plugins/agy-hooks/hook.mjs";
import { rootKey,taskSnapshot } from "../plugins/agy/lib/history.mjs";
import { registry,changeFrontdesk,frontdeskMode } from "../plugins/agy/lib/registry.mjs";
import { kiroMode,changeKiro,kiroUsage,excludedKiroTurns } from "../plugins/agy/lib/kiro-state.mjs";
import { relaySubmit } from "../plugins/agy/lib/kiro-flow.mjs";
import { parseKiro } from "../plugins/agy/lib/kiro-commands.mjs";
import { beginNative,performNative } from "../plugins/agy/lib/native-dispatch.mjs";
import { lookupReceipt } from "../plugins/agy/lib/receipt-info.mjs";

const text=value=>[{type:"text",text:value}];
const ok={kind:"message",text:"通过"};
const job={kind:"work",text:"核对编号"};
function parse(value) {return parseKiro(text(value));}
test("only anchored Kiro and Crew commands or owned skills select a route",()=>{
  for (const s of ["请讲讲 /kiro","/kirooff 用途","/kirox","/crewfoo","[/kiro]","[$kiro](/tmp/kiro/SKILL.md)"]) assert.equal(parse(s),null);
  assert.equal(parse("/kirooff").kind,"off");
  assert.equal(parse("/kiro\n【kiro】 once x").kind,"once");
  assert.equal(parse("{/kiro} model auto").model,"auto");
  assert.equal(parse("/crew run hello").task,"hello");
  assert.equal(parse("/crew cancel").kind,"help");
  assert.equal(parse("/kiro full").kind,"help");
  assert.equal(parse("/kiro review x").kind,"review");
});

async function fixture(t) {
  const folder=mkdtempSync(path.join(tmpdir(),"relay-flow-")), previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=folder;
  const root=await rootKey(folder),db=registry(true),thread=randomUUID();
  t.after(()=>{
    db.close();
    if(previous===undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
    rmSync(folder,{force:true,recursive:true,maxRetries:3});
  });
  const state={db,root,thread,folder,turns:[],calls:[],opened:[],probes:0,model:"claude-sonnet-4.5",account:"account1",ready:true};
  const context={cwd:folder,sandbox_policy:{type:"danger-full-access"},approval_policy:"never",permission_profile:{type:"disabled"}};
  const host={close(){},async request(method,params) {
    if(method==="thread/read") return {thread:{id:thread,cwd:folder}};
    if(method==="thread/turns/list") return {data:params.sortDirection==="asc" ? state.turns : [state.now]};
    throw Error(method);
  }};
  const deps={connect:async()=>host,policy:async()=>context,hooks:async()=>({status:"ready",kiroReady:state.ready}),
    probe:async()=>{state.probes++;return {authenticated:true,models:[{id:state.model},{id:"auto"}],accountKey:state.account};},
    open:async options=>{
      const sid=options.sessionId || randomUUID();
      state.opened.push(sid);
      return {model:options.model,sessionId:sid,close(){},async prompt(prompt,{onUsage}){
        state.calls.push(prompt);
        const event={sessionId:sid,turnId:randomUUID(),index:0,credits:0.125};
        onUsage(event);onUsage(event);onUsage({...event,replay:true,index:1});
        const value=state.answers.shift();
        if (typeof value==="function") return JSON.stringify(value(prompt));
        if(value instanceof Error) throw value;
        return typeof value==="string" ? value:JSON.stringify(value);
      }};
    },crew:async cmd=>({text:"已排队 "+cmd.task})};
  const hook=(event,extra={})=>route({cwd:folder,session_id:thread,turn_id:state.now.id,hook_event_name:event,...extra},
    async()=>true,async()=>null,async()=>state.now);
  async function input(prompt,answers=[],register=true) {
    state.now={id:randomUUID(),items:[{type:"userMessage",id:randomUUID(),content:text(prompt)}]};
    state.turns.push(state.now);
    state.meta={threadId:thread,turnId:state.now.id};
    state.answers=answers;
    return register ? await hook("UserPromptSubmit",{prompt}) : {};
  }
  const send=(review,dispatch)=>relaySubmit(folder,state.meta,{review,dispatch},deps);
  const mode=()=>kiroMode(db,root,thread);
  const agy=()=>frontdeskMode(db,root,thread);
  return Object.assign(state,{input,send,hook,mode,agy,context,host});
}

test("Kiro activation excludes agy, survives ordinary messages and isolates audit, model and permission changes",async t=>{
  const s=await fixture(t);
  changeFrontdesk(s.db,s.root,s.thread,true,randomUUID(),s.agy(),true);
  await s.input("/kiro once hello",[ok]);
  assert.match((await s.hook("PreToolUse",{tool_name:"shell"})).hookSpecificOutput.permissionDecision,/deny/);
  assert.equal((await s.send()).text,"通过");
  assert.ok(s.agy().active && s.agy().fullExecution);
  await s.input("/kiro");await s.send();
  assert.ok(s.mode().active && !s.mode().fullExecution && !s.agy().active);
  for (const prompt of ["first","second","/kiro review 片段","third"]) {
    assert.match((await s.input(prompt,[ok])).hookSpecificOutput.additionalContext,/relay_submit/);
    const value=await s.send();
    assert.equal(value.text,"通过");
    assert.equal((await s.send()).receipt,value.receipt);
    assert.deepEqual(await s.hook("Stop",{last_assistant_message:"通过"}),{});
  }
  const [once,a,b,audit,c]=s.opened;
  assert.notEqual(a,once); assert.equal(a,b);assert.equal(a,c);assert.notEqual(a,audit);
  s.context.approval_policy="unknown";
  await s.input("权限变了",[ok]);await s.send();
  assert.notEqual(s.opened.at(-1),a);
  await s.input("/kiro model auto");await s.send();
  assert.equal(s.mode().model,"auto");
  s.account="another";
  await s.input("换号后",[ok]);assert.match((await s.send()).text,/账号已更换/);
  const total=kiroUsage(s.db,s.root,s.thread);
  assert.equal(total.credits,0.75);assert.equal(total.turnCredits,0.125);
  await s.input("/kirooff");await s.send();
  assert.ok(!s.mode().active);
  await s.input("normal");assert.equal(await s.send(),null);
  const snapshot=await taskSnapshot(s.host,s.thread,s.folder,excludedKiroTurns(s.db,s.root,s.thread));
  assert.deepEqual(snapshot.turnIds,[s.now.id]);
});

test("work requires fresh proof, deduplicates submission and review and rejects fake IDs",async t=>{
  const s=await fixture(t);
  await s.input("/kiro once 检查文件",[job,ok]);
  const w=await s.send();
  assert.equal(w.kind,"work"); assert.equal((await s.send()).workId,w.workId);
  assert.deepEqual(await s.hook("PreToolUse",{tool_name:"shell"}),{});
  const report={workId:w.workId,outcome:"completed",report:"验证通过 password=private"};
  assert.equal((await s.send({...report,workId:randomUUID()})).kind,"notice");
  for(const item of [{type:"mcpToolCall",tool:"relay_status",status:"completed"},
    {type:"dynamicToolCall",tool:"save",status:"inProgress"},{type:"commandExecution",exitCode:1,status:"failed"}]) {
    s.now.items.push(item);
    assert.equal((await s.send(report)).kind,"work");
  }
  s.now.items.push({type:"commandExecution",status:"completed",exitCode:0,aggregatedOutput:"pass 3\nprivate path"});
  const receipt=await s.send(report);
  assert.equal(receipt.kind,"message"); assert.equal((await s.send(report)).receipt,receipt.receipt);
  assert.equal(s.calls.length,2);
  assert.equal(s.opened[0],s.opened[1]); assert.doesNotMatch(s.calls[1],/private/);
  assert.match(s.calls[1],/pass 3/);
  const stored=await lookupReceipt(s.folder,s.meta,receipt.receipt,async()=>s.host);
  assert.equal(stored.provider,"kiro");
  assert.equal(stored.usage.turnCredits,0.25);
  assert.deepEqual(stored.usage.stages.map(x=>x.stage),["intake","review"]);
  assert.ok(!JSON.stringify(stored.usage).includes(s.account));
});

test("a changed input cannot authorize an already proposed file operation or trigger another call",async t=>{
  const s=await fixture(t);
  await s.input("/kiro once 准备数据",[job]);
  const w=await s.send();
  s.now.items.push({type:"userMessage",id:randomUUID(),content:text("/kiro once 取消")});
  assert.equal((await s.send({workId:w.workId,outcome:"completed",report:"ok"})).kind,"notice");
  assert.equal(s.calls.length,1);
});

test("task soft budget stops before the next model request and new account starts without a prior total",async t=>{
  const s=await fixture(t);
  const name="CODEX_AGY_KIRO_TASK_CREDITS",prior=process.env[name];
  process.env[name]="0.1";
  t.after(()=>{if(prior==null) delete process.env[name];else process.env[name]=prior;});
  await s.input("/kiro once 检查",[job,ok]);
  const w=await s.send();
  s.now.items.push({type:"commandExecution",status:"completed",exitCode:0});
  assert.match((await s.send({workId:w.workId,outcome:"completed",report:"ok"})).text,/预算/);
  assert.equal(s.calls.length,1);
  changeKiro(s.db,s.root,s.thread,{active:true,accountKey:"new-account"});
  assert.equal(kiroUsage(s.db,s.root,s.thread),null);
});

test("quota failure after execution only allows explicitly requested read-only recovery",async t=>{
  const s=await fixture(t);
  await s.input("/kiro once 验证写入",[job,Error("额度不足")]);
  const w=await s.send();
  s.now.items.push({type:"fileChange",status:"completed",changes:[{path:"ok.txt"}]});
  assert.match((await s.send({workId:w.workId,report:"已读回",outcome:"completed"})).text,/验收未完成/);
  assert.equal((await s.send()).kind,"notice");
  await s.input("/kiro resume",[ok]);assert.equal((await s.send()).text,"通过");
  assert.match(s.calls.at(-1),/已读回/);assert.notEqual(s.opened.at(-1),s.opened[0]);
  await s.input("/kiro resume");assert.match((await s.send()).text,/没有待补/);
});

test("untrusted model cannot execute, repair into an edit, or repeat a denied operation",async t=>{
  const s=await fixture(t);
  const edit={kind:"write",path:"out.txt",text:"bad"};
  for (const [prompt,answers] of [["/kiro once 写 out.txt",[edit]],["/kiro full 写 out.txt",["invalid",edit]],["/kiro review read",[job]]]) {
    await s.input(prompt,answers);
    assert.equal((await s.send()).kind,"notice");
  }
  await s.input("/kiro once 写 out.txt",[job,job]);
  const w=await s.send();
  s.now.items.push({type:"commandExecution",status:"declined"});
  assert.match((await s.send({workId:w.workId,outcome:"completed",report:"ok"})).text,/不允许再次/);
  assert.match(s.calls.at(-1),/blocked/);
});

test("Crew does not acquire Kiro or change the current selection, old Hooks fail closed",async t=>{
  const s=await fixture(t);
  await s.input("/crew run test");
  assert.match((await s.send()).text,/已排队 test/); assert.equal(s.probes,0);
  s.ready=false;
  await s.input("/kiro once x",[],false);
  assert.match((await s.send()).text,/旧版/);
  assert.equal(s.probes,0);
  const before=s.mode();
  changeKiro(s.db,s.root,s.thread,{active:true,model:"auto"});
  assert.throws(()=>changeKiro(s.db,s.root,s.thread,{active:false,expectedRevision:before.revision}));
  changeFrontdesk(s.db,s.root,s.thread,true,randomUUID(),s.agy());
  assert.equal(s.mode().active,false);
});

test("controlled file tickets bind exact content and denial has no disk effect",{skip:!["win32","darwin"].includes(process.platform)},async t=>{
  const s=await fixture(t);
  for (const decision of ["stop","run"]) {
    const target=decision+".txt";
    await s.input("/kiro full 写入 "+target+" 内容 abc",[{kind:"write",path:target,text:"abc"},ok]);
    const w=await beginNative(s.meta,dispatch=>s.send(null,dispatch),{relay:true});
    assert.equal(w.provider,"kiro");
    const args={ticket:w.ticket,action:w.action,decision};
    await assert.rejects(performNative(s.meta,{...args,action:{...w.action,kind:"read"}}));
    const result=await performNative(s.meta,args);
    await assert.rejects(performNative(s.meta,args));
    if(decision==="stop") {
      assert.equal(result.kind,"notice");
      assert.throws(()=>readFileSync(path.join(s.folder,target)));
    } else {
      assert.equal(result.text,"通过");
      assert.equal(readFileSync(path.join(s.folder,target),"utf8"),"abc");
    }
  }
});

test("a natural one-turn assignment gets a fresh executor, two nonces and no persistent execution right",async t=>{
  const s=await fixture(t);
  await s.input("/kiro"); await s.send();
  let first,second,visits=0;
  const nonce=p=>/"assignmentId":"([a-f0-9-]+)"/.exec(p)?.[1];
  await s.input("Kiro 亲自写入 demo.txt",[
    p=>({kind:"self",assignmentId:first=nonce(p)}),
    p=>{second=nonce(p);return {kind:"write",path:"demo.txt",text:"x",assignmentId:first};},
  ]);
  const blocked=await s.send(null,()=>{visits++;});
  assert.match(blocked.text,/指派复核未通过/);
  assert.ok(first && second && first!==second);
  assert.equal(visits,0);assert.notEqual(s.opened[0],s.opened[1]);
  assert.equal(s.mode().fullExecution,false);
  await s.input("上句只是举例，不执行",[{kind:"self",assignmentId:first}]);
  assert.match((await s.send(null,()=>{visits++;})).text,/指派无效/);
  assert.equal(visits,0);
});

test("a leaked assignment ID is corrected without repeating a verified file action",{skip:!["win32","darwin"].includes(process.platform)},async t=>{
  const s=await fixture(t);
  await s.input("/kiro"); await s.send();
  const nonce=p=>/"assignmentId":"([a-f0-9-]+)"/.exec(p)?.[1];
  let second,visits=0;
  await s.input("本轮请 Kiro 亲自写入 demo.txt 并读回编号 73",[
    p=>({kind:"self",assignmentId:nonce(p)}),
    p=>({kind:"write",path:"demo.txt",text:"73",assignmentId:second=nonce(p)}),
    ()=>({kind:"message",text:second}),
    p=>{assert.match(p,/禁止发起文件操作/);return {kind:"message",text:"73"};},
  ]);
  const result=await s.send(null,()=>{visits++;return "run";});
  assert.equal(result.text,"73");
  assert.equal(readFileSync(path.join(s.folder,"demo.txt"),"utf8"),"73");
  assert.equal(visits,1);
  assert.equal(s.mode().fullExecution,false);
});

test("CSV readback and lost acknowledgement permit one correction, one physical append and one receipt",async t=>{
  const s=await fixture(t);
  const file=path.join(s.folder,"orders.csv");
  await s.input("/kiro once 追加一次并核对 orders.csv",[job,{kind:"work",text:"仅补充行数证据，禁止重写"},ok]);
  const w=await s.send();
  const report={workId:w.workId,outcome:"completed",report:"已写入"};
  assert.equal((await s.send(report)).workId,w.workId);
  appendFileSync(file,"id,amount\n7,92\n");
  s.now.items.push({type:"fileChange",id:"append",status:"completed",changes:[{path:file}]});
  const extra=await s.send(report);
  assert.equal(extra.kind,"work");assert.notEqual(extra.workId,w.workId);
  assert.equal((await s.send()).workId,extra.workId);
  assert.equal((await s.send(report)).kind,"notice");
  const result=readFileSync(file,"utf8");
  s.now.items.push({type:"commandExecution",status:"completed",exitCode:0,aggregatedOutput:"verified rows=1"});
  const final={...report,workId:extra.workId,report:"读回 1 条记录"};
  const lost=await s.send(final);
  assert.equal((await s.send(final)).receipt,lost.receipt);
  assert.equal((await s.send()).receipt,lost.receipt);
  assert.equal(result,"id,amount\n7,92\n");
  assert.equal(readFileSync(file,"utf8"),result);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM receipts").get().n,1);
  assert.equal(s.calls.length,3);
});
