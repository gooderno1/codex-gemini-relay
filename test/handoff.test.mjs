import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { registry, changeFrontdesk, frontdeskMode, claim, saveReply } from "../plugins/agy/lib/registry.mjs";
import { flow, admit, bindUser, finalReceipt, assignWork, executionEvents, newEvidence, parseDecision, askDecision } from "../plugins/agy/lib/workflow.mjs";
import { route } from "../plugins/agy-hooks/hook.mjs";
import { hasRoutingHooks, hookStatus } from "../plugins/agy/lib/routing.mjs";

async function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),"agy-flow-test-"));
  const previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=dir;
  const db=registry(true), root=await rootKey(dir), thread=randomUUID(), turn=randomUUID();
  t.after(()=>{
    db.close();
    if (previous === undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  const key=[root,thread,turn];
  const event=(name,extra={},failure=null)=>route({cwd:dir,session_id:thread,turn_id:turn,hook_event_name:name,...extra},
    async()=>true,async()=>failure);
  return {db,root,thread,turn,key,event};
}
test("enabled chat cannot do other work or finish on its own before agy receives the message",async t=>{
  const {db,root,thread,key,event}=await fixture(t);
  changeFrontdesk(db,root,thread,true,"card-on",frontdeskMode(db,root,thread));
  await event("UserPromptSubmit",{prompt:"收到请回复"});
  assert.equal(flow(db,key).phase,"intake");
  assert.equal((await event("PreToolUse",{tool_name:"Bash"})).hookSpecificOutput.permissionDecision,"deny");
  assert.deepEqual(await event("PreToolUse",{tool_name:"mcp__agy-local__agy_submit"}),{});
  const guard=await event("Stop",{last_assistant_message:"收到"});
  assert.equal(guard.decision,"block");
  await event("UserPromptSubmit",{prompt:guard.reason});
  assert.equal(flow(db,key).corrections,1);
  assert.deepEqual(await event("Stop",{session_id:randomUUID(),last_assistant_message:"收到"}),{});
});
test("pending work, rework, and verbatim final have distinct stopping conditions",async t=>{
  const {db,key,root,thread,turn,event}=await fixture(t);
  const owner=claim(db,root,thread), hash="user-a";
  admit(db,key,"做测试");bindUser(db,key,hash);
  const decision={kind:"work",text:"读取工作目录中的文件",evidence:"tools"};
  const command={turn,id:"one",type:"commandExecution",status:"completed",output:"first"};
  const events=executionEvents({events:[command,{turn,id:"m",type:"mcpToolCall",server:"agy-local",tool:"agy_submit"}]},turn);
  const first=assignWork(db,key,decision,events,owner.lease,hash);
  assert.ok(!finalReceipt(db,key));
  assert.deepEqual(newEvidence(flow(db,key),events),[]);
  assert.deepEqual(await event("PreToolUse",{tool_name:"Bash"}),{});
  assert.equal((await event("Stop",{last_assistant_message:first.task})).decision,"block");
  const after=[...events,{...command,id:"two",output:"second"}];
  assert.deepEqual(newEvidence(flow(db,key),after),[after[1]]);
  const revised=assignWork(db,key,decision,after,owner.lease,hash);
  assert.notEqual(revised.workId,first.workId);
  const answer="已验收。\n\n第二段。";
  saveReply(db,{root,thread,turn,hash,answer,lease:owner.lease,digest:"x",gaps:[]});
  assert.equal(flow(db,key).phase,"final");
  assert.ok((await event("Stop",{last_assistant_message:"已验收。"})).systemMessage);
  assert.equal(flow(db,key).corrections,0);
  assert.deepEqual(await event("Stop",{last_assistant_message:answer}),{});
  admit(db,key,"更正用户要求");
  assert.equal(finalReceipt(db,key),null);
  assert.equal(flow(db,key).phase,"intake");
  assert.throws(()=>assignWork(db,key,decision,[],owner.lease,hash));
  bindUser(db,key,"user-b");
  assert.equal(finalReceipt(db,key,"user-a").answer,answer);
});
test("a refused relay terminates and never schedules another attempt",async t=>{
  const {db,key,event}=await fixture(t);
  admit(db,key,"test");
  const result=await event("Stop",{last_assistant_message:"未通过"},"用户拒绝了转交");
  assert.equal(result.continue,false);
  assert.match(result.stopReason,/用户拒绝/);
  assert.equal(flow(db,key).phase,"failed");
  assert.deepEqual(await event("Stop",{last_assistant_message:"再次说明错误"}),{continue:false,stopReason:result.stopReason});
});
test("a later native hook recovers missed intake and excludes a turn started before the switch",async t=>{
  const {db,root,thread}=await fixture(t);
  changeFrontdesk(db,root,thread,true,"card-on",frontdeskMode(db,root,thread));
  const check=async ms=>{
    const stamp=ms.toString(16).padStart(12,"0");
    const turn=stamp.slice(0,8)+"-"+stamp.slice(8)+"-7000-8000-000000000001";
    const tool={cwd:root,session_id:thread,turn_id:turn,hook_event_name:"PreToolUse",tool_name:"Bash"};
    const result=await route(tool,async()=>true,async()=>null,async()=>({id:turn,items:[{type:"userMessage",content:[{type:"text",text:"查验文件"}]}]}));
    return {result,row:flow(db,[root,thread,turn])};
  };
  const prior=await check(Date.now()-5000);
  assert.deepEqual(prior.result,{});assert.ok(!prior.row);
  const active=await check(Date.now()+5000);
  assert.equal(active.result.hookSpecificOutput.permissionDecision,"deny");
  assert.equal(active.row.phase,"intake");
});
test("only the three enabled trusted hooks of the same plugin qualify",()=>{
  const hooks=["userPromptSubmit","preToolUse","stop"].map(eventName=>({eventName,enabled:true,trustStatus:"trusted",pluginId:"agy-hooks@codex-agy-local"}));
  assert.equal(hasRoutingHooks([{hooks}]),true);
  for (const changed of [{enabled:false},{trustStatus:"untrusted"},{trustStatus:"modified"},{pluginId:"other"},{pluginId:"agy@codex-agy-local"}])
    assert.equal(hasRoutingHooks([{hooks:[hooks[0],hooks[1],{...hooks[2],...changed}]}]),false);
});
test("readiness distinguishes missing, disabled and unreviewed hooks from an unreadable host", async () => {
  const pluginId = "agy-hooks@codex-agy-local";
  const hooks = [
    {pluginId, eventName:"userPromptSubmit", enabled:true, trustStatus:"untrusted"},
    {pluginId, eventName:"preToolUse", enabled:false, trustStatus:"trusted"},
    {pluginId:"other", eventName:"stop", enabled:true, trustStatus:"trusted"}
  ];
  const rpc = {request:async () => ({data:[{hooks}]})};
  const pending = await hookStatus("fixture", rpc, true);
  assert.equal(pending.status, "action_required");
  assert.deepEqual(pending.checks.map(c => c.status), ["review_required","disabled","missing"]);
  rpc.request = async () => { throw Error("unavailable"); };
  assert.equal((await hookStatus("fixture", rpc, true)).status, "unknown");
});
test("malformed agy decisions cannot become a final or an executable instruction",async()=>{
  assert.equal(parseDecision("请 Codex 做这件事"),null);
  assert.equal(parseDecision('{"kind":"work","text":"读取","evidence":"shell"}'),null);
  assert.deepEqual(await askDecision(async()=>"甲\n\n乙",async()=>'{"kind":"message","text":"甲\\n\\n乙"}',"x"),{kind:"message",text:"甲\n\n乙"});
  await assert.rejects(askDecision(async()=>"NO",async()=>'{"kind":"message","text":"YES"}',"x",{strict:true}),{code:"AGY_FORMAT"});
  for(const raw of ['{"kind":"work","text":"写入"}',"已发送。","⚠ agent executor error: bad"]) {
    await assert.rejects(askDecision(async()=>raw,async()=>assert.fail("must not reformat"),"x",
      {mode:"intake",allowProse:true,userTask:"能给同事发一封邮件吗？"}),{code:"AGY_FORMAT"});
  }
  assert.equal((await askDecision(async()=>"这是合成术语的定义。",async()=>assert.fail("extra prompt"),"x",
    {mode:"intake",allowProse:true,userTask:"什么是合成术语？"})).text,"这是合成术语的定义。");
  await assert.rejects(askDecision(async()=>"格式错误",async()=>"仍然错误","x"),/未返回/);
});
test("personal execution needs the current user's instruction and cannot silently hand off work",()=>{
  const self=JSON.stringify({kind:"self",instruction:"这次 agy 你自己全程完成"});
  assert.deepEqual(parseDecision(self,{mode:"intake",userTask:"写个文件。这次 agy 你自己全程完成。"}),{kind:"self"});
  assert.equal(parseDecision(self,{mode:"intake",userTask:"按之前的主题写个文件。"}),null);
  assert.equal(parseDecision(self),null);
  assert.equal(parseDecision('{"kind":"self","instruction":"写个文件"}',{mode:"intake",userTask:"写个文件"}),null);
  const fallback={kind:"work",evidence:"tools",text:"向宿主申请这次操作"};
  assert.equal(parseDecision(JSON.stringify(fallback),{mode:"self"}),null);
  const handoff="这次操作缺权限时交给 Codex 申请";
  assert.deepEqual(parseDecision(JSON.stringify({...fallback,handoff}),{mode:"self",userTask:handoff}),fallback);
  assert.equal(parseDecision(JSON.stringify({...fallback,handoff}),{mode:"full",userTask:handoff}),null);
  assert.equal(parseDecision(JSON.stringify({...fallback,handoff:"交给 Codex"}),{mode:"self",userTask:"不要交给 Codex 处理"}),null);
  assert.equal(parseDecision('{"kind":"self","instruction":"亲自执行"}',{mode:"intake",userTask:"不要让 agy 亲自执行"}),null);
});
