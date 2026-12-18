import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { frontdeskMode, modeAt, registry } from "../plugins/agy/lib/registry.mjs";
import { flow } from "../plugins/agy/lib/workflow.mjs";
import { cardModes, macBoardRoutes } from "../plugins/agy/overlay/chat-mode.mjs";
import { routeReader } from "../plugins/agy/lib/desktop-routes.mjs";
import { route } from "../plugins/agy-hooks/hook.mjs";

function uuid7(time=Date.now()) {
  const stamp=time.toString(16).padStart(12,"0");
  return stamp.slice(0,8)+"-"+stamp.slice(8)+"-7"+randomUUID().slice(15);
}
async function fixture(t) {
  const home=mkdtempSync(path.join(tmpdir(),"relay-draft-")), prev=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=home;
  const root=await rootKey(home);
  const client="client-new-thread:"+randomUUID();
  const thread=uuid7(Date.now()-90000); // Desktop preallocates the ID before the click.
  const header={hwnd:1,epoch:1,pid:123,started:Date.now()-100000,newChat:true,title:"",project:"Example"};
  const catalog=new DatabaseSync(path.join(home,"state_5.sqlite")), db=registry(true);
  catalog.exec("CREATE TABLE projects(id,name); CREATE TABLE project_roots(project_id,position,path); INSERT INTO projects VALUES(1,'Example')");
  catalog.prepare("INSERT INTO project_roots VALUES(1,0,?)").run(home);
  const folder=path.join(home,...new Date().toISOString().slice(0,10).split("-"));
  mkdirSync(folder,{recursive:true});
  const log=(name=client,route="/",win=1,pid=123)=>appendFileSync(path.join(folder,"desktop-"+pid+"-t0-a.log"),
    new Date().toISOString()+" info IAB_LIFECYCLE received browser sidebar owner sync browserTabId=null conversationId="+name+
    " originWebContentsId=1 ownerRoutePath="+route+" windowId="+win+"\n");
  log();
  const reader=(_,observe)=>routeReader(home,observe);
  const card=async(prior=null,control="reception",view=header,confirm=async()=>true)=>{
    const inspect=cardModes({home,prior,checkHooks:async()=>({status:"ready"}),
      readRoutes:view.macOS ? macBoardRoutes(home) : reader(),confirm});
    try {return {...await inspect(view,prior?.token,control),binding:inspect.binding()};}
    finally {inspect.close();}
  };
  const prompt=(id=thread,turn=uuid7(),text="首条普通消息")=>route({cwd:home,session_id:id,turn_id:turn,
    hook_event_name:"UserPromptSubmit",prompt:text},async()=>true,async()=>null,undefined,undefined,reader);
  t.after(()=>{
    db.close();catalog.close();
    if(prev===undefined) delete process.env.CODEX_AGY_DATA;else process.env.CODEX_AGY_DATA=prev;
    rmSync(home,{recursive:true,force:true});
  });
  return {root,db,client,thread,header,card,log,prompt,reader,home};
}

test("a confirmed draft receives its first ordinary message, including full execution, before a title exists", async t=>{
  const {root,db,client,thread,card,log,prompt}=await fixture(t);
  const draft=await card();
  assert.ok(draft.newChat && draft.available && !draft.active && draft.token);
  const active=await card(draft.binding);
  assert.ok(active.active && !active.fullExecution);
  assert.ok((await card(draft.binding)).stale);
  const full=await card(active.binding,"fullExecution");
  assert.ok(full.fullExecution && full.active);
  assert.equal(frontdeskMode(db,root,thread).active,false);
  const turn=uuid7();
  log(client,"/local/"+client);
  const pending=prompt(thread,turn);
  setTimeout(()=>log(client,"/local/"+thread),40);
  assert.match((await pending).hookSpecificOutput.additionalContext,/agy_submit/);
  assert.equal(flow(db,[root,thread,turn]).phase,"intake");
  assert.equal(modeAt(db,root,thread,parseInt(turn.replaceAll("-","").slice(0,12),16)).fullExecution,true);
  assert.equal(db.prepare("SELECT count(*) n FROM frontdesk_drafts").get().n,0);
  assert.deepEqual(await prompt(uuid7()),{});
});
test("another chat, remote host, mismatched window or process cannot consume a draft",async t=>{
  const {root,db,client,thread,card,log,prompt}=await fixture(t);
  const draft=await card();
  await card(draft.binding);
  log(client,"/local/"+thread+"?hostId=remote");
  log(client,"/local/"+thread,2);
  log(client,"/local/"+thread,1,222);
  log("client-new-thread:"+randomUUID(),"/local/"+thread);
  assert.deepEqual(await prompt(),{});
  assert.equal(frontdeskMode(db,root,thread).active,false);
});
test("draft can be disabled before send, and a changed draft invalidates a click",async t=>{
  const {client,thread,card,log,prompt}=await fixture(t);
  const active=await card((await card()).binding);
  assert.ok(!(await card(active.binding)).active);
  const prior=(await card()).binding;
  log("client-new-thread:"+randomUUID());
  assert.ok((await card(prior)).stale);
  log(client,"/local/"+thread);
  assert.deepEqual(await prompt(),{});
});
test("only one unambiguous visible draft is writable and an empty project defers the hook check",async t=>{
  const {client,thread,header,card,log,prompt}=await fixture(t);
  const draft=await card(null,"reception",{...header,project:""});
  assert.ok(draft.available && !draft.hookState);
  assert.ok(!(await card(draft.binding,"reception",{...header,project:""},async()=>false)).available);
  log("client-new-thread:"+randomUUID(),"/",2);
  assert.ok(!(await card()).available);
  const direct={...header,project:"",documentRoute:"/local/"+client};
  const selected=await card(null,"reception",direct);
  assert.ok((await card(selected.binding,"reception",direct)).active);
  log(client,"/local/"+thread);
  assert.match((await prompt()).hookSpecificOutput.additionalContext,/agy_submit/);
});
test("a switch made after submission cannot capture that input, and an explicit exit wins",async t=>{
  const {db,root,client,thread,card,log,prompt}=await fixture(t);
  await card((await card()).binding);
  log(client,"/local/"+thread);
  assert.deepEqual(await prompt(thread,uuid7(Date.now()-5000)),{});
  assert.match((await prompt(thread,uuid7(),"/agyoff")).hookSpecificOutput.additionalContext,/退出/);
  assert.equal(frontdeskMode(db,root,thread).active,false);
});
test("a delayed first route is recoverable before the first tool, without relying on a title",async t=>{
  const {db,root,client,thread,card,log,reader,home}=await fixture(t);
  await card((await card()).binding);
  const turn=uuid7();
  log(client,"/local/"+thread);
  const input={hook_event_name:"PreToolUse",session_id:thread,turn_id:turn,cwd:home,tool_name:"Bash"};
  const result=await route(input,async()=>true,async()=>null,async()=>({id:turn,
    items:[{type:"userMessage",content:[{type:"text",text:"合成数据"}]}]}),undefined,reader);
  assert.equal(result.hookSpecificOutput.permissionDecision,"deny");
  assert.equal(flow(db,[root,thread,turn]).phase,"intake");
  assert.equal(frontdeskMode(db,root,thread).active,true);
});

test("Mac draft switching requires one focused window and a fresh local route, then binds the first turn once", async t => {
  const {root,db,header,client,thread,card,log,prompt} = await fixture(t);
  const mac = {...header,macOS:true,macWindowCount:1,canDock:true};
  const visible = await card(null,"reception",mac);
  assert.ok(visible.available && visible.token && visible.canDock);
  const rejected = await card(visible.binding,"reception",{...mac,macWindowCount:2});
  assert.ok(!rejected.available && !rejected.token);
  const changed = await card(visible.binding,"reception",mac,async()=>{
    log("client-new-thread:"+randomUUID());
    return true;
  });
  assert.ok(!changed.available && changed.stale);
  log(client);
  const updated = await card(null,"reception",mac);
  const enabled = await card(updated.binding,"reception",mac);
  assert.ok(enabled.active && !enabled.fullExecution);
  log(client,"/local/"+thread);
  assert.match((await prompt()).hookSpecificOutput.additionalContext,/agy_submit/);
  assert.ok(frontdeskMode(db,root,thread).active);
  assert.equal(db.prepare("SELECT count(*) AS n FROM frontdesk_drafts").get().n,0);
  assert.ok(!(await card(enabled.binding,"fullExecution",mac)).available);
});

test("Mac drafts in two windows require a focused client ID and only bind the selected client's first turn",async t=>{
  const {root,db,header,client,thread,card,log,prompt}=await fixture(t);
  const second="client-new-thread:"+randomUUID();
  const mac={...header,macOS:true,macWindowCount:2,hwnd:"left"};
  const left={...mac,macDocumentRoute:"/local/"+client};
  const right={...mac,hwnd:"right",macDocumentRoute:"/local/"+second};
  const read=(h,previous,confirm)=>card(previous?.binding,"reception",h,confirm);
  log(second,"/local/"+second,2);
  for(const h of [mac,{...mac,documentRoute:left.macDocumentRoute},
    {...mac,macDocumentRoute:"/local/"+thread},{...mac,macDocumentRoute:"/local/client-new-thread:"+randomUUID()},
    {...mac,macDocumentRoute:left.macDocumentRoute+"?hostId=remote"}]){
    const blocked=await read(h);
    assert.ok(!blocked.available && !blocked.token);
  }
  const first=await read(left);
  assert.ok(first.newChat && first.token && !first.active);
  assert.equal(first.binding.id,client);
  const switched=await read(right,first);
  assert.ok(switched.stale && !switched.active);
  assert.equal(switched.binding.id,second);
  assert.equal(switched.binding.window,"2");
  const moved=await read(right,switched,async()=>{log("client-new-thread:"+randomUUID(),"/",2);return true;});
  assert.ok(!moved.available && !moved.token);
  // The registry lazily creates its draft table on the first write.
  assert.ok(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='frontdesk_drafts'").get());
  log(client,"/local/"+client,2);
  assert.ok(!(await read(left)).token);
  log(second,"/local/"+second,2);
  const fresh=await read(right);
  const enabled=await read(right,fresh);
  assert.ok(enabled.active && !enabled.fullExecution);
  assert.ok((await read(right,fresh)).stale);
  assert.ok(!(await read(left)).active);
  const row=db.prepare("SELECT client,window_id FROM frontdesk_drafts").get();
  assert.equal(row.client,second);
  assert.equal(row.window_id,"2");
  log(second,"/local/"+thread,2);
  assert.match((await prompt()).hookSpecificOutput.additionalContext,/agy_submit/);
  assert.ok(frontdeskMode(db,root,thread).active);
  assert.equal(db.prepare("SELECT count(*) AS n FROM frontdesk_drafts").get().n,0);
  assert.ok(!(await read(right)).token);
  assert.ok(!(await read(mac)).token);
});
