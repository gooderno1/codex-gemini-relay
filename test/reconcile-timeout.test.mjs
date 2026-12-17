import test from "node:test";
import assert from "node:assert/strict";
import { importFixture } from "./fixture-import.mjs";
import { mkdtemp, mkdir, writeFile, appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { registry, changeFrontdesk, frontdeskMode } from "../plugins/agy/lib/registry.mjs";

async function lostAcknowledgement(t,fullExecution,media=false) {
  const cwd=await mkdtemp(path.join(tmpdir(),"agy-reconcile-"));
  const sessions=path.join(cwd,"sessions");
  await mkdir(sessions);
  const {env}=process, saved={CODEX_HOME:env.CODEX_HOME,CODEX_AGY_DATA:env.CODEX_AGY_DATA};
  env.CODEX_HOME=cwd; env.CODEX_AGY_DATA=path.join(cwd,"state");
  const threadId=randomUUID(), turnId=randomUUID(), meta={threadId,turnId};
  const log=path.join(sessions,"rollout-"+threadId+".jsonl");
  await writeFile(log,[
    {type:"session_meta",payload:{id:threadId}},
    {type:"event_msg",payload:{type:"task_started",turn_id:turnId}},
    {type:"turn_context",payload:{turn_id:turnId,cwd,approval_policy:"never",sandbox_policy:{type:"danger-full-access"},permission_profile:{type:"disabled"}}},
  ].map(r=>JSON.stringify(r)).join("\n"));
  const task=fullExecution ? "/agy 写一次结果并核验" : "/agy 这次 agy 亲自执行，写一次结果并核验";
  const turn={id:turnId,itemsView:"full",items:[{type:"userMessage",id:"user",content:[{type:"text",text:task}]}]};
  if (fullExecution) {
    const db=registry(true),root=await rootKey(cwd);
    try { changeFrontdesk(db,root,threadId,true,"card",frontdeskMode(db,root,threadId),true); }
    finally { db.close(); }
  }
  const target=path.join(cwd,"result.txt");
  let writes=0, reviews=0;
  globalThis.timeoutProbe={
    openCodex:async()=>({request:async m=>m==="thread/read"?{thread:{cwd,path:log}}:{data:[turn]},close:async()=>{}}),
    openAgy:async(_,opts)=>({close:async()=>{},ask:async blocks=>{
      if(opts.nativeFrontdesk){
        writes++;
        await appendFile(target,"done\n");
        opts.onTool({toolCallId:"op",kind:"edit",status:"completed",title:"result.txt"});
        if (media) throw Object.assign(new Error("媒体超过 24 MiB。"),{code:"AGY_MEDIA_LIMIT"});
        throw Object.assign(new Error("没有收到最终回执"),{code:"AGY_PROMPT_DISCONNECTED"});
      }
      assert.equal(opts.relayOnly,true);
      const route = blocks[0].text.match(/\{"kind":"self","assignmentId":"[0-9a-f]+"\}/);
      if (route) return route[0];
      reviews++;
      return JSON.stringify({kind:"message",text:"读回一行结果。"});
    }}),
  };
  t.after(()=>{delete globalThis.timeoutProbe;for(const [k,v] of Object.entries(saved)){if(v===undefined)delete env[k];else env[k]=v;}});
  const {submit}=await importFixture(new URL("../plugins/agy/lib/submit.mjs?reconciliation-test="+fullExecution+"-"+media,import.meta.url),{
    "./process.mjs":"export const openCodex=(...args)=>globalThis.timeoutProbe.openCodex(...args)",
    "./antigravity.mjs":"export const openAgy=(...args)=>globalThis.timeoutProbe.openAgy(...args)",
  });
  const dispatch=()=>{throw Error("Unexpected execution permission request")};
  const first=await submit(cwd,meta,false,null,dispatch);
  if (fullExecution) {
    assert.equal(first.kind,"message");
    assert.equal(first.failure,media?"AGY_MEDIA_LIMIT":"AGY_TURN_FAILED");
    assert.match(first.text,media?/24 MiB/:/全量执行回执连接中断/);
    assert.match(first.text,/已有工具记录/);
    assert.doesNotMatch(first.text,/result.txt/);
    assert.deepEqual(await submit(cwd,meta,false,null,dispatch),first);
    assert.deepEqual(await submit(cwd,meta,false,{workId:randomUUID(),outcome:"blocked",report:"check"},dispatch),first);
    assert.equal(await readFile(target,"utf8"),"done\n");
    assert.equal(writes,1);
    assert.equal(reviews,0);
    return;
  }
  assert.equal(first.evidence,"reconcile");
  assert.match(first.task,/completed/);
  assert.equal((await submit(cwd,meta,false,null,dispatch)).workId,first.workId);
  const check=await readFile(target,"utf8");
  assert.equal(check,"done\n");
  turn.items.push({type:"commandExecution",id:"verification",command:"read result.txt",status:"completed",exitCode:0,aggregatedOutput:check});
  const final=await submit(cwd,meta,false,{workId:first.workId,outcome:"completed",report:check},dispatch);
  assert.equal(final.kind,"message");
  assert.equal((await submit(cwd,meta,false,null,dispatch)).text,final.text);
  assert.equal(writes,1);
  assert.equal(reviews,1);
}
test("lost acknowledgement returns one reconciliation job and never repeats its write", t=>lostAcknowledgement(t,false));
test("full execution reports a lost acknowledgement without a handoff or a repeated write", t=>lostAcknowledgement(t,true));
test("media overflow after a write delivers one cached failure and never replays the write",t=>lostAcknowledgement(t,true,true));
