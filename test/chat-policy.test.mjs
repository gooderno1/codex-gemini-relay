import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, link, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chatPolicy, policyMode } from "../plugins/agy/lib/chat-policy.mjs";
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
  const args={ticket:view.workId,decision:"run",action:view.action};
  await assert.rejects(performNative({...meta,turnId:"other"},args));
  await assert.rejects(performNative(meta,{...args,action:{...args.action,input:{CommandLine:"other"}}}));
  assert.deepEqual(await performNative(meta,{...args,decision:"stop"}),{result:"deny"});
  await assert.rejects(performNative(meta,args));
});
