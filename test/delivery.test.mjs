import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { rootKey, sha } from "../plugins/agy/lib/history.mjs";
import { registry, claim, saveReply } from "../plugins/agy/lib/registry.mjs";
import { admit, bindUser, flow, finalReceipt, assignWork } from "../plugins/agy/lib/workflow.mjs";
import { route } from "../plugins/agy-hooks/hook.mjs";

const body="## 完成\n合计 135 分钟。\n\n";
const receipt=body+"<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[fixture]\n</citation_entries>\n<rollout_ids>\n"+randomUUID()+"\n</rollout_ids>\n</oai-mem-citation>";

async function fixture(t,answer=receipt) {
  const cwd=mkdtempSync(path.join(tmpdir(),"relay-delivery-")), previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=cwd;
  const root=await rootKey(cwd), thread=randomUUID(), turn=randomUUID(), key=[root,thread,turn];
  const db=registry(true);
  t.after(()=>{
    db.close();
    if (previous===undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
    rmSync(cwd,{recursive:true,force:true});
  });
  const user={type:"userMessage",id:randomUUID(),content:[{type:"text",text:"汇总"}]};
  const hash=sha(JSON.stringify([user.id,user.content]));
  const {lease}=claim(db,root,thread);
  admit(db,key,"汇总"); bindUser(db,key,hash);
  for(let n=0;n<16;n++) assignWork(db,key,{text:"核算 "+n,evidence:"tools"},[],lease,hash);
  saveReply(db,{root,thread,turn,hash,answer,lease,digest:"synthetic",gaps:[]});
  const current={id:turn,items:[user,{type:"mcpToolCall",server:"agy-local",tool:"agy_review",
    status:"completed",result:{structuredContent:{kind:"message",text:answer}}}]};
  const call=(last,extra={},read=async()=>current)=>route(
    {cwd,session_id:thread,turn_id:turn,hook_event_name:"Stop",last_assistant_message:last,...extra},
    async()=>true,async()=>null,read);
  return {call,db,key,current};
}

test("published replies never trigger a second final after repeated reviews",async t=>{
  const {call,db,key}=await fixture(t);
  for (const text of [receipt,body,body.replaceAll("\n","\r\n"),body.replace("完成\n","完成\n\n")])
    assert.deepEqual(await call(text),{});
  for (const text of [body.replace("135","13"),"## 完成",receipt+"\n另有变动"]) {
    const result=await call(text);
    assert.ok(result.systemMessage && !result.decision && !result.reason);
  }
  assert.equal(flow(db,key).corrections,0);
  assert.equal(finalReceipt(db,key).answer,receipt);
});
test("a code change or malformed citation triggers a warning, never a replay",async t=>{
  const code="~~~\n# title\nbody\n~~~";
  const {call}=await fixture(t,code+"\n"+receipt.slice(0,-1));
  assert.ok((await call(code+"\n"+body)).systemMessage);
  assert.ok((await call((code+"\n"+receipt.slice(0,-1)).replace("title\n","title\n\n"))).systemMessage);
});
test("a missing Stop field needs affirmative evidence and one atomic cache recovery",async t=>{
  const {call,current,db,key}=await fixture(t);
  assert.ok((await call(null,{},async()=>null)).systemMessage);
  assert.ok((await call(null,{},async()=>{throw Error("unavailable")})).systemMessage);
  assert.ok((await call(null,{stop_hook_active:true})).systemMessage);
  current.items.push({type:"agentMessage",phase:"final_answer",text:body});
  assert.deepEqual(await call(null),{});
  current.items.pop();
  current.items.push({type:"userMessage",id:randomUUID(),content:current.items[0].content});
  assert.ok((await call(null)).systemMessage);
  current.items.pop();
  const pair=await Promise.all([call(null),call(null)]);
  assert.equal(pair.filter(r=>r.decision==="block").length,1);
  await call(null,{hook_event_name:"UserPromptSubmit",prompt:pair.find(r=>r.reason).reason});
  assert.equal(flow(db,key).corrections,1);
  assert.equal(finalReceipt(db,key).answer,receipt);
  assert.ok((await call("")).systemMessage);
  assert.deepEqual(await call(body),{});
  assert.equal((await call(null,{hook_event_name:"PreToolUse",tool_name:"Bash"})).hookSpecificOutput.permissionDecision,"deny");
});
test("a changed user input wins while a missing final is being checked",async t=>{
  const {call,current,db,key}=await fixture(t);
  const result=await call(null,{},async()=>{admit(db,key,"新要求");return current;});
  assert.ok(result.systemMessage && !result.decision);
  assert.equal(finalReceipt(db,key),null);
  assert.equal(flow(db,key).corrections,0);
});
