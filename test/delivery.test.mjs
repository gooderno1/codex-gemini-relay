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
import { checkDelivery } from "../plugins/agy-hooks/delivery.mjs";

const body="## 完成\n合计 135 分钟。\n\n";
const receipt=body+"<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[fixture]\n</citation_entries>\n<rollout_ids>\n"+randomUUID()+"\n</rollout_ids>\n</oai-mem-citation>";

async function fixture(t,answer=receipt,gaps=[]) {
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
  saveReply(db,{root,thread,turn,hash,answer,lease,digest:"synthetic",gaps});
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
test("only a single terminal line break in plain prose can be ignored",async t=>{
  const answer="合成回执 123";
  for (const line of [answer,"收到。","已完成汇总，共 135 分钟。","The total is 135 minutes."]) {
    assert.equal(checkDelivery(line,line+"\n"),"format");
    assert.equal(checkDelivery(line+"\r\n",line),"format");
  }
  const {call,db,key,current}=await fixture(t,answer);
  assert.deepEqual(await call(answer+"\n"),{});
  current.items.push({type:"agentMessage",phase:"final_answer",text:answer+"\n"});
  assert.deepEqual(await call(null),{});
  for (const altered of [answer+"\n\n","\n"+answer,answer+" ",answer+"。","**"+answer+"**","合成回执 12","合成回执  123"]) {
    const result=await call(altered);
    assert.match(result.systemMessage,/kind=message.*text.*未自动重发/);
    assert.ok(!result.decision && !result.reason);
  }
  assert.equal(finalReceipt(db,key).answer,answer);
  assert.equal(flow(db,key).corrections,0);
});
test("literal text, commands, links, Markdown and code retain significant whitespace",()=>{
  for (const line of ["git status","git add .","echo 你好","ls","Get-Location","/agy","  缩进","内容  ",
    "表格|字段","链接 https://example.org","[链接](https://example.org)","## 标题","**强调**",
    "~~~js\nreturn 1;\n~~~","第一行\n第二行","中文\t值",'{"id":1}',"123"]) {
    assert.equal(checkDelivery(line,line+"\n"),"different",line);
    assert.equal(checkDelivery(line+"\n",line),"different",line);
  }
  assert.equal(checkDelivery("已执行。","未执行。"),"different");
  assert.equal(checkDelivery("核对 https://a.example","核对 https://b.example"),"different");
  assert.equal(checkDelivery("## 示例\n\n内容","## 示例\n内容",true),"different");
});
test("a verbatim receipt warns on a terminal newline even when Stop must re-read the visible message",async t=>{
  const answer="请保留换行。\n";
  const {call,db,key,current}=await fixture(t,answer,["synthetic-private-gap","AGY_EXACT_TEXT"]);
  assert.deepEqual(await call(answer),{});
  assert.deepEqual(await call(answer.replace("\n","\r\n")),{});
  const changed=answer.slice(0,-1);
  current.items.push({type:"agentMessage",phase:"final_answer",text:changed});
  for (const result of [await call(changed), await call(null)]) {
    assert.match(result.systemMessage,/有差异.*text/);
    assert.doesNotMatch(result.systemMessage,/AGY_EXACT_TEXT|synthetic-private-gap/);
    assert.ok(!result.decision && !result.reason);
  }
  assert.equal(flow(db,key).corrections,0);
  assert.equal(finalReceipt(db,key).answer,answer);
});
test("a code change or malformed citation triggers a warning, never a replay",async t=>{
  const code="~~~\n# title\nbody\n~~~";
  const {call}=await fixture(t,code+"\n"+receipt.slice(0,-1));
  assert.ok((await call(code+"\n"+body)).systemMessage);
  assert.ok((await call((code+"\n"+receipt.slice(0,-1)).replace("title\n","title\n\n"))).systemMessage);
});
test("only the receipt viewer on the agy server is allowed after a final",async t=>{
  const {call,db,key}=await fixture(t);
  const before=flow(db,key);
  const request=tool_name=>call(null,{hook_event_name:"PreToolUse",tool_name});
  for (const name of ["agy_message","mcp__agy-local__agy_message","mcp__agy_local__agy_message"])
    assert.deepEqual(await request(name),{});
  for (const name of ["mcp__other__agy_message","mcp__prefix-agy-local__agy_message","mcp__agy-local__agy_message_extra","agy_message_write"])
    assert.equal((await request(name)).hookSpecificOutput.permissionDecision,"deny");
  assert.deepEqual(flow(db,key),before);
  assert.equal(finalReceipt(db,key).answer,receipt);
});
test("a missing Stop field needs affirmative evidence and one atomic cache recovery",async t=>{
  const {call,current,db,key}=await fixture(t);
  assert.ok((await call(null,{},async()=>null)).systemMessage);
  assert.ok((await call(null,{},async()=>{throw Error("unavailable")})).systemMessage);
  assert.ok((await call(null,{stop_hook_active:true})).systemMessage);
  current.items[1].result.isError=true;
  assert.ok((await call(null)).systemMessage);
  delete current.items[1].result.isError;
  current.items[1].error={message:"failure"};
  assert.ok((await call(null)).systemMessage);
  delete current.items[1].error;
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
