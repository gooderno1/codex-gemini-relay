import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, link, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chatPolicy, inspectTurnPolicy, policyMode } from "../plugins/agy/lib/chat-policy.mjs";
import { scopedTarget, scopedFile } from "../plugins/agy/lib/scoped-files.mjs";
import { beginNative, performNative } from "../plugins/agy/lib/native-dispatch.mjs";

const full = {approval_policy:"never",sandbox_policy:{type:"danger-full-access"},permission_profile:{type:"disabled"}};
function restricted(cwd,type="workspace-write") {
  return {cwd,approval_policy:"on-request",sandbox_policy:{type,network_access:false},permission_profile:{
    type:"managed",network:"restricted",file_system:{type:"restricted",entries:[
      {access:"read",path:{type:"special",value:{kind:"root"}}},
      {access:"write",path:{type:"path",path:cwd}},
      {access:"read",path:{type:"path",path:path.join(cwd,".git")}},
    ]}}};
}
test("match the actual thread, latest turn and project before using a host profile", async () => {
  const dir=await mkdtemp(path.join(tmpdir(),"agy-policy-")), file=path.join(dir,"rollout-thread.jsonl");
  await writeFile(file, [ {type:"session_meta",payload:{id:"thread"}}, {type:"turn_context",payload:{...full,turn_id:"earlier",cwd:dir}},
    {type:"event_msg",payload:{type:"task_started",turn_id:"now"}}, {type:"turn_context",payload:{...restricted(dir),turn_id:"now"}} ].map(o=>JSON.stringify(o)).join("\n"));
  assert.equal(await chatPolicy(file,"thread","now",dir,dir),"workspace-write");
  for(const [thread,turn,cwd] of [["other","now",dir],["thread","earlier",dir],["thread","now",tmpdir()]])
    assert.equal(await chatPolicy(file,thread,turn,cwd,dir),"unknown");
  assert.equal(policyMode(full),"full");
  assert.equal(policyMode({...full,approval_policy:"on-request"}),"unknown");
  assert.equal(policyMode({...full,permission_profile:{}}),"unknown");
  assert.equal(policyMode(restricted(dir,"read-only")),"read-only");
  assert.equal(policyMode(null),"unknown");
  await appendFile(file,'\n'+JSON.stringify({type:"event_msg",payload:{type:"task_complete",turn_id:"now"}}));
  assert.equal(await chatPolicy(file,"thread","now",dir,dir),"unknown");
});
const threadId = "01941000-0001-7000-8000-000000000001";
const revision = "01941000-0002-7000-9000-000000000002";
const rollout = "rollout-2025-01-01T12-00-00-" + threadId;
const meta = id => ({type:"session_meta",payload:{id,session_id:id}});
const event = (type, turn_id) => ({type:"event_msg",payload:{type,turn_id}});
const context = (cwd, turn_id, policy=full) => ({type:"turn_context",payload:{cwd,turn_id,...policy}});
const lines = (...rows) => rows.map(row=>JSON.stringify(row)+"\n").join("");
async function policyLab(t) {
  const dir = await mkdtemp(path.join(tmpdir(),"agy-policy-revision-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const sessions = path.join(dir,"sessions");
  await mkdir(sessions);
  return {dir,sessions,original:path.join(sessions,rollout+".jsonl"),edited:path.join(sessions,rollout+"_"+revision+".jsonl")};
}

test("interrupted chat, edited resubmission and follow-up each use only their live turn", async t => {
  const {dir,sessions,original,edited} = await policyLab(t);
  const check = (file,turn)=>chatPolicy(file,threadId,turn,dir,sessions);
  await writeFile(original,lines(meta(threadId),event("task_started","first"),context(dir,"first")));
  assert.equal(await check(original,"first"),"full");
  await appendFile(original,lines(event("turn_aborted","first")));
  assert.equal(await check(original,"first"),"unknown");

  await writeFile(edited,lines(meta(threadId),event("task_started","retry"),context(dir,"retry")));
  assert.equal(await check(edited,"retry"),"full");
  assert.equal(await check(original,"retry"),"unknown");
  assert.equal(await check(edited,"first"),"unknown");
  await appendFile(edited,lines(event("task_complete","retry"),event("task_started","follow-up")));
  assert.equal(await check(edited,"retry"),"unknown");
  assert.equal(await check(edited,"follow-up"),"unknown");
  await appendFile(edited,lines(context(dir,"follow-up")));
  assert.equal(await check(edited,"follow-up"),"full");
  await appendFile(edited,lines(event("task_complete","follow-up")));
  assert.equal(await check(edited,"follow-up"),"unknown");
});

test("edited rollout requires a single valid suffix and matching path, thread, project and profile", async t => {
  const {dir,sessions,original,edited} = await policyLab(t);
  const check = file=>chatPolicy(file,threadId,"now",dir,sessions);
  const data = (id=threadId,cwd=dir,policy=full)=>lines(meta(id),event("task_started","now"),context(cwd,"now",policy));
  // An otherwise valid sibling must never substitute for the host-selected file.
  await writeFile(original,data());
  assert.equal(await check(original),"full");
  assert.equal(await check(edited),"unknown");
  for (const suffix of ["","backup",revision.slice(1),revision.replace("-7000-","-4000-"),
    revision.replace("-9000-","-0000-"),revision+"_"+revision,revision+".bak"]) {
    const file = path.join(sessions,rollout+"_"+suffix+".jsonl");
    await writeFile(file,data());
    assert.equal(await check(file),"unknown",suffix);
  }
  for (const file of [path.join(dir,path.basename(edited)), edited.replace(threadId,revision)]) {
    await writeFile(file,data());
    assert.equal(await check(file),"unknown",path.basename(file));
  }
  for (const invalid of [data(revision),data(threadId,sessions),data(threadId,dir,{...full,approval_policy:"on-request"})]) {
    await writeFile(edited,invalid);
    assert.equal(await check(edited),"unknown");
  }
  for (const mode of ["read-only","workspace-write"]) {
    await writeFile(edited,data(threadId,dir,restricted(dir,mode)));
    assert.equal(await check(edited),mode);
  }
});

test("policy failures identify the cause without exposing paths, identifiers or log content", async t => {
  const {dir,sessions,edited} = await policyLab(t);
  const start = lines(meta(threadId),event("task_started","now"));
  const valid = start + lines(context(dir,"now"));
  const reasons = new Set();
  for (const [file,data,expected] of [
    [null,null,/未提供.*路径/],
    [edited,null,/无法读取/],
    [path.join(dir,path.basename(edited)),valid,/目录之外/],
    [path.join(sessions,"private-data.jsonl"),valid,/文件名/],
    [edited,lines(meta(revision)),/聊天标识不匹配/],
    [edited,valid + lines(event("turn_aborted","now")),/进行中回合/],
    [edited,start,/未找到.*权限/],
    [edited,start + lines(context(sessions,"now")),/工作目录.*不匹配/],
    [edited,start + lines(context(dir,"now",{approval_policy:"private-data"})),/审批或沙箱/],
    [edited,start + '{"type":"turn_context","payload":private-data}',/无法解析/],
  ]) {
    if (data !== null) await writeFile(file,data);
    const result = await inspectTurnPolicy(file,threadId,"now",dir,sessions);
    assert.deepEqual(Object.keys(result),["reason"]);
    assert.match(result.reason,expected);
    assert.doesNotMatch(result.reason,/[/\\]|agy-policy-revision-|01941000-|private-data/);
    assert.ok(!reasons.has(result.reason));
    reasons.add(result.reason);
  }
});

test("file provider admits only plain paths with both workspace and managed-profile access", () => {
  const ctx=restricted(path.resolve("test"));
  const write=p=>({op:"write",path:p,text:"hello"});
  assert.equal(scopedTarget(ctx,write("report.txt")),path.join(ctx.cwd,"report.txt"));
  for(const name of ["../outside.txt",".git/config","report.txt:stream","NUL","alias~1","dir/CON.txt","end."])
    assert.equal(scopedTarget(ctx,write(name)),null,name);
  assert.equal(scopedTarget(restricted(ctx.cwd,"read-only"),write("report.txt")),null);
  assert.equal(scopedTarget(ctx,{op:"execute",path:"cmd"}),null);
  const second = path.resolve("second-root");
  ctx.sandbox_policy.writable_roots=[second];
  assert.equal(scopedTarget(ctx,write(path.join(second,"new.txt"))),null);
  ctx.permission_profile.file_system.entries.push({access:"write",path:{type:"path",path:second}});
  if (process.platform==="win32") assert.equal(scopedTarget(ctx,write(path.join(second,"new.txt"))),path.join(second,"new.txt"));
  ctx.permission_profile.file_system.entries.push({access:"none",path:{type:"path",path:path.join(ctx.cwd,"private")}});
  assert.equal(scopedTarget(ctx,{op:"read",path:"private/password"}),null);
  ctx.permission_profile.file_system.entries.push({access:"none",path:{type:"glob",pattern:"secret*"}});
  assert.equal(scopedTarget(ctx,write("report.txt")),null);
});
test("Win32 file handle preserves identity and denies linked targets", {skip:process.platform!=="win32"},async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"agy-locked-")),cwd=path.join(root,"work");
  await mkdir(cwd);
  const ctx=restricted(cwd), external=path.join(root,"private");
  await writeFile(external,"keep");await link(external,path.join(cwd,"linked"));
  await assert.rejects(scopedFile(ctx,{op:"write",path:"linked",text:"changed"}));
  assert.equal(await readFile(external,"utf8"),"keep");
  await scopedFile(ctx,{op:"write",path:"new.txt",text:"一"});
  await scopedFile(ctx,{op:"write",path:"new.txt",text:"二"});
  assert.equal((await scopedFile(ctx,{op:"read",path:"new.txt"})).text,"二");
});
test("native dispatch binds the whole action, thread and turn and consumes an authorization once", async()=>{
  const meta={threadId:"t",turnId:"u"};
  const r={toolCall:{kind:"execute",rawInput:{CommandLine:"node sum.cjs"}},options:[{kind:"allow_once",optionId:"allow"},{kind:"reject_once",optionId:"deny"}]};
  const view=await beginNative(meta,async dispatch=>({result:await dispatch(r,async()=>true,"u")}));
  assert.ok(view.ticket && view.ticket===view.workId);
  const args={ticket:view.ticket,decision:"run",action:view.action};
  await assert.rejects(performNative({...meta,turnId:"other"},args));
  await assert.rejects(performNative(meta,{...args,action:{...args.action,input:{CommandLine:"other"}}}));
  assert.deepEqual(await performNative(meta,{...args,decision:"stop"}),{result:"deny"});
  await assert.rejects(performNative(meta,args));
});
