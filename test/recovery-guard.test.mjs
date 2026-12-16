import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,appendFile,readFile,rm} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {tmpdir} from "node:os";
import path from "node:path";
import {importFixture} from "./fixture-import.mjs";
import {rootKey} from "../plugins/agy/lib/history.mjs";
import {registry,changeFrontdesk,frontdeskMode} from "../plugins/agy/lib/registry.mjs";
import {beginNative,performNative} from "../plugins/agy/lib/native-dispatch.mjs";

const overflow=()=>Object.assign(new Error("24 MiB"),{code:"AGY_MEDIA_LIMIT",limitBytes:25165824});
const disconnect=()=>Object.assign(new Error("SENSITIVE-log"),{code:"AGY_PROMPT_DISCONNECTED"});
const reply=text=>JSON.stringify({kind:"message",text});
async function fixture(t,scenario){
  const cwd=await mkdtemp(path.join(tmpdir(),"recovery-guard-"));
  const backup={CODEX_HOME:process.env.CODEX_HOME,CODEX_AGY_DATA:process.env.CODEX_AGY_DATA};
  Object.assign(process.env,{CODEX_HOME:cwd,CODEX_AGY_DATA:path.join(cwd,"state")});
  const root=await rootKey(cwd),db=registry(true),threadId=randomUUID(),turnId=randomUUID(),meta={threadId,turnId};
  const target=path.join(cwd,"once.txt");
  const log=path.join(cwd,"sessions","rollout-"+threadId+".jsonl");
  await mkdir(path.dirname(log));
  await writeFile(log,[{type:"session_meta",payload:{id:threadId}},
    {type:"event_msg",payload:{type:"task_started",turn_id:turnId}},
    {type:"turn_context",payload:{turn_id:turnId,cwd,approval_policy:"never",sandbox_policy:{type:"danger-full-access"},permission_profile:{type:"disabled"}}}
  ].map(v=>JSON.stringify(v)).join("\n"));
  const user={type:"userMessage",id:"input",content:[{type:"text",text:"/agy 本轮按要求处理"}]};
  const turn={id:turnId,itemsView:"full",items:[user]};
  changeFrontdesk(db,root,threadId,true,"card",frontdeskMode(db,root,threadId),true);
  t.after(async()=>{
    delete globalThis.guardTest;
    db.close();
    for(const [k,v] of Object.entries(backup)) if(v===undefined)delete process.env[k];else process.env[k]=v;
    await rm(cwd,{recursive:true,force:true,maxRetries:3});
  });
  const sessions=[], requests=[];
  const action={toolCall:{kind:"edit",toolCallId:"once",rawInput:{Path:target,Content:"row\n"}},
    options:[{optionId:"run",kind:"allow_once"},{optionId:"stop",kind:"reject_once"}]};
  globalThis.guardTest={
    host:async()=>({request:async m=>m==="thread/read"?{thread:{id:threadId,cwd,path:log}}:{data:[turn]},close:async()=>{}}),
    agent:async(_,opts)=>{
      const id=opts.sessionId??randomUUID();
      const info={native:opts.nativeFrontdesk,id,closed:false};
      sessions.push(info);
      if(!opts.sessionId)await opts.newSession?.(id);
      return {sessionId:id,close:async()=>{info.closed=true;},ask:async blocks=>{
        requests.push(info);
        if (!opts.nativeFrontdesk) {
          assert.equal(opts.relayOnly,true);
          assert.equal(opts.plan,true);
          assert.equal(sessions[0].closed,true);
          assert.notEqual(sessions[0].id,id);
          assert.ok(!blocks[0].text.includes(target));
          if(scenario==="repairPermission"){
            assert.equal(await opts.permission(action),null);
            return reply("已完成。");
          }
          if(scenario==="repairDisconnect")throw disconnect();
          if(scenario==="repairWork")return JSON.stringify({kind:"work",text:"repeat",evidence:"tools"});
          return reply("已完成。");
        }
        if(scenario==="before" || scenario==="twice"){
          if(scenario==="twice" || requests.length===1)throw overflow();
          return reply("ok");
        }
        if(scenario==="inputChanged"){
          turn.items.push({...user,id:"revised",content:[{type:"text",text:"停止当前任务"}]});
          throw overflow();
        }
        const decision=await opts.permission(action);
        if(decision!=="run")throw overflow();
        if(scenario==="approvedUnknown")throw overflow();
        await appendFile(target,"row\n");
        opts.onTool({toolCallId:"once",status:"completed",kind:"edit",title:"SENSITIVE-file"});
        if(scenario==="after") throw overflow();
        if(scenario==="deniedAfter"){
          await opts.permission(action);
          throw overflow();
        }
        if(scenario==="unknown")throw new Error("SENSITIVE-path");
        return "已完成。";
      }};
    },
  };
  const {submit}=await importFixture(new URL("../plugins/agy/lib/submit.mjs?guard="+scenario,import.meta.url),{
    "./process.mjs":"export const openCodex=(...args)=>globalThis.guardTest.host(...args)",
    "./antigravity.mjs":"export const openAgy=(...args)=>globalThis.guardTest.agent(...args)"
  });
  const invoke=review=>beginNative(meta,(dispatch,signal)=>submit(cwd,meta,false,review,dispatch,signal));
  const perform=(item,decision)=>performNative(meta,{ticket:item.workId,action:item.action,decision});
  const stats=()=>JSON.parse(db.prepare("SELECT stats FROM receipt_stats").get().stats);
  const cached=async first=>{
    const n=requests.length;
    assert.deepEqual(await invoke(),first);
    assert.deepEqual(await invoke({workId:randomUUID(),outcome:"completed",report:"cache"}),first);
    assert.equal(requests.length,n);
    assert.equal(stats().cacheReads,2);
  };
  return {requests,sessions,invoke,perform,stats,cached,disk:()=>readFile(target,"utf8")};
}
for(const scenario of ["before","twice"]) test("no tool events permit exactly one media recovery: "+scenario,async t=>{
  const f=await fixture(t,scenario);
  const first=await f.invoke();
  assert.equal(first.kind,"message");
  if(scenario==="before")assert.equal(first.text,"ok");
  else assert.equal(first.failure,"AGY_MEDIA_LIMIT");
  assert.equal(f.sessions.length,2);
  assert.notEqual(f.sessions[0].id,f.sessions[1].id);
  assert.equal(f.stats().recoveries,1);
  await f.cached(first);
  await assert.rejects(f.disk(),{code:"ENOENT"});
});
test("a changed user input stops recovery before opening a replacement session",async t=>{
  const f=await fixture(t,"inputChanged");
  const result=await f.invoke();
  assert.ok(result.failure);
  assert.equal(f.sessions.length,1);
  assert.equal(f.stats().recoveries,0);
  await assert.rejects(f.disk(),{code:"ENOENT"});
});
test("permission granted with no completion event still prevents re-execution",async t=>{
  const f=await fixture(t,"approvedUnknown");
  const ticket=await f.invoke();
  assert.ok(ticket.native);
  const result=await f.perform(ticket,"run");
  assert.equal(result.failure,"AGY_MEDIA_LIMIT");
  assert.match(result.text,/可能已生效/);
  assert.equal(f.sessions.length,1);
  assert.equal(f.stats().recoveries,0);
  await f.cached(result);
  await assert.rejects(f.disk(),{code:"ENOENT"});
});
for(const scenario of ["after","repair","repairPermission","repairDisconnect","repairWork","unknown","deniedAfter"])
  test("one authorized write survives "+scenario+" without another execution",async t=>{
    const f=await fixture(t,scenario);
    const first=await f.invoke();
    assert.ok(first.native);
    let result=await f.perform(first,"run");
    if(scenario==="deniedAfter")result=await f.perform(result,"stop");
    assert.equal(result.kind,"message");
    assert.equal(f.requests.filter(r=>r.native).length,1);
    assert.equal(f.stats().effects,"written");
    assert.equal(f.stats().recoveries,0);
    if(scenario.startsWith("repair"))assert.equal(f.stats().repairs,1);
    if(scenario==="repair")assert.equal(result.text,"已完成。");
    else {
      assert.ok(result.failure);
      assert.match(result.text,/写入工具报告完成/);
    }
    assert.doesNotMatch(result.text,/SENSITIVE/);
    await f.cached(result);
    assert.equal(await f.disk(),"row\n");
  });
