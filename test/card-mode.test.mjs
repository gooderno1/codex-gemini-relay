import test from "node:test";
import assert from "node:assert/strict";
import { cardModes, selectChat, updateRoutes } from "../plugins/agy/overlay/chat-mode.mjs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { tmpdir } from "node:os";
import { registry, changeFrontdesk, frontdeskMode, modeAt } from "../plugins/agy/lib/registry.mjs";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { route } from "../plugins/agy-hooks/hook.mjs";

const id = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const row = { id, cwd:"D:\\work\\demo", title:"本轮验收" };
const header = {project:"demo", title:row.title};
test("a restarted card worker requires the same foreground, binding and switch revision", async t=>{
  const home=mkdtempSync(path.join(tmpdir(),"agy-foreground-"));
  const previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=home;
  const catalog=new DatabaseSync(path.join(home,"state_5.sqlite"));
  catalog.exec("CREATE TABLE threads(id,cwd,title)");
  const insert=catalog.prepare("INSERT INTO threads VALUES(?,?,?)");
  for (const key of [id,other]) insert.run(key,home,row.title);
  const db=registry(true),root=await rootKey(home);
  t.after(()=>{
    catalog.close();db.close();
    if(previous===undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
    rmSync(home,{recursive:true,force:true});
  });
  const source={titleButton:true,hwnd:1,pid:11,started:99,title:row.title,documentRoute:"/local/"+id};
  const call=async(prior=null,ok=true,header=source,action="reception")=>{
    const inspect=cardModes({home,prior:structuredClone(prior),confirm:async()=>ok,checkHooks:async()=>({status:"ready"})});
    try {
      const mode=await inspect(header,prior?.token,action);
      return {mode,binding:inspect.binding()};
    } finally { inspect.close(); }
  };
  const {binding}=await call();
  assert.ok(binding?.token);
  assert.equal((await call(binding,false)).mode.available,false);
  for(const changed of [{hwnd:2},{started:100},{documentRoute:"/local/"+other}])
    assert.ok((await call(binding,true,{...source,...changed})).mode.stale);
  assert.equal(frontdeskMode(db,root,id).active,false);
  assert.equal(frontdeskMode(db,root,other).active,false);
  const enabled=await call(binding);
  assert.ok(enabled.mode.active);
  assert.ok((await call(binding)).mode.stale);
  const full=await call(enabled.binding,true,source,"fullExecution");
  assert.ok(full.mode.active && full.mode.fullExecution);
  assert.equal((await call(full.binding)).mode.active,false);
});

test("only bind a visible title when project and current route independently agree", () => {
  assert.deepEqual(selectChat(header,[row],[id]),row);
  assert.equal(selectChat(header,[row],[other]),null);
  assert.equal(selectChat({...header,project:"other"},[row],[id]),null);
  assert.equal(selectChat(header,[row,{...row,id:other}],[id]),null);
  assert.equal(selectChat({...header,documentRoute:"/local/"+other},[row,{...row,id:other}],[id]).id,other);
  assert.equal(selectChat({...header,documentRoute:"/local/"+id+"?hostId=remote"},[row],[id]),null);
});
test("a title button needs a local route and cannot disambiguate projects by itself", () => {
  const button = {title:row.title, titleButton:true, project:""};
  const duplicate = {...row,id:other,cwd:"D:\\work\\another"};
  assert.equal(selectChat(button,[row],[id]),row);
  assert.equal(selectChat({...button,titleButton:false},[row],[id]),null);
  assert.equal(selectChat({...button,project:"wrong"},[row],[id]),null);
  assert.equal(selectChat(button,[row],[]),null);
  assert.equal(selectChat(button,[row],[other]),null);
  assert.equal(selectChat(button,[row,duplicate],[id]),null);
  assert.equal(selectChat({...button,documentRoute:"/local/"+other},[row,duplicate],[id]),duplicate);
  assert.equal(selectChat({...button,documentRoute:"/local/"+id+"?hostId=remote"},[row],[id]),null);
});
test("only a routed parent can disregard its own same-root attachments", () => {
  const button={title:row.title,titleButton:true,project:""};
  const child={...row,id:other,parentId:id};
  const secondChild={...child,id:"10000000-0000-4000-8000-000000000003"};
  const family=[child,row,secondChild];
  assert.equal(selectChat(button,family,[id]),row);
  for(const ids of [[],[other],[id,other],[secondChild.id],[other,secondChild.id]])
    assert.equal(selectChat(button,family,ids),null);
  assert.equal(selectChat(button,[row,{...child,parentId:null}],[id]),null);
  assert.equal(selectChat(button,[row,{...child,cwd:"D:\\work\\elsewhere"}],[id]),null);
  assert.equal(selectChat(button,[row,child,{...secondChild,parentId:other}],[id]),null);
  assert.equal(selectChat({...button,documentRoute:"/local/"+other},family,[id]),child);
});

test("an attached title alias restores only the original controls and ambiguous projects never inherit trust",async t=>{
  const folder=mkdtempSync(path.join(tmpdir(),"agy-same-title-")),previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=folder;
  const catalog=new DatabaseSync(path.join(folder,"state_5.sqlite"));
  t.after(()=>{
    catalog.close();
    if(previous===undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
  });
  catalog.exec("CREATE TABLE threads(id,cwd,title,attached_thread_parent_id)");
  const insert=catalog.prepare("INSERT INTO threads VALUES(?,?,?,?)");
  insert.run(id,folder,"original text",null);
  insert.run(other,folder,"different original text",id);
  const shared="同一标题";
  writeFileSync(path.join(folder,"session_index.jsonl"),[id,other].map(key=>JSON.stringify({id:key,thread_name:shared})).join("\n"));
  const root=await rootKey(folder);
  const header={hwnd:1,titleButton:true,title:shared,project:""};
  let ids=[id],hooks={status:"ready"},lastRefresh=false,calls=0;
  const inspect=cardModes({home:folder,readRoutes:()=>ids,checkHooks:async(dir,_,refresh)=>{
    assert.equal(dir,root); calls++;lastRefresh=refresh;return hooks;
  }});
  const parent=await inspect(header);
  assert.ok(parent.available && parent.token && !parent.readOnly && !parent.active);
  assert.equal(parent.hookState,"ready");
  const enabled=await inspect(header,parent.token,"reception");
  assert.ok(enabled.active);
  ids=[other];
  const child=await inspect(header,enabled.token,"fullExecution");
  assert.ok(!child.available && !child.token && !child.active && child.hookState==="ready");
  ids=[id];
  const recovered=await inspect(header,enabled.token,"reception");
  assert.ok(recovered.active && !recovered.fullExecution && recovered.token!==enabled.token);
  catalog.prepare("UPDATE threads SET attached_thread_parent_id=NULL WHERE id=?").run(other);
  const ambiguous=await inspect(header,recovered.token,"reception");
  assert.ok(!ambiguous.available && !ambiguous.token && ambiguous.hookState==="ready");
  hooks={status:"action_required",checks:[{name:"登记本条消息",status:"disabled"}],hint:"设置 → Hooks"};
  const pending=await inspect(header,null,"refreshHooks");
  assert.ok(lastRefresh && !pending.available && !pending.token && pending.hookLabel==="Hooks 未启用");
  assert.deepEqual(pending.checks,hooks.checks);
  hooks={status:"unknown"};
  assert.equal((await inspect(header)).hookState,"unknown");
  const before=calls;
  ids=[];
  assert.equal((await inspect(header)).hookState,undefined);
  ids=[id];
  catalog.prepare("UPDATE threads SET cwd=? WHERE id=?").run(path.dirname(folder),other);
  assert.equal((await inspect(header)).hookState,undefined);
  assert.equal((await inspect({...header,documentRoute:"/local/"+id+"?hostId=remote"})).hookState,undefined);
  assert.equal(calls,before);
  const db=registry();
  try {
    assert.equal(frontdeskMode(db,root,id).active,true);
    assert.equal(frontdeskMode(db,root,id).fullExecution,false);
    assert.equal(frontdeskMode(db,root,other).active,false);
    assert.equal(db.prepare("SELECT count(*) AS count FROM frontdesk_switches").get().count,1);
  }finally{db.close();}
});
test("old reception stays delegated; execution clicks bind to one chat, revision and turn time",async t=>{
  const folder=mkdtempSync(path.join(tmpdir(),"agy-mode-upgrade-")), previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=folder;
  t.after(()=>{
    if(previous===undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
  });
  const root=await rootKey(folder);
  const old=new DatabaseSync(path.join(folder,"state.sqlite"));
  old.exec("CREATE TABLE frontdesk_modes(root TEXT,thread TEXT,active INTEGER,control_turn TEXT,PRIMARY KEY(root,thread)); CREATE TABLE frontdesk_switches(root TEXT,thread TEXT,control_turn TEXT,active INTEGER,changed_ms INTEGER,PRIMARY KEY(root,thread,control_turn))");
  old.prepare("INSERT INTO frontdesk_modes VALUES(?,?,1,'legacy')").run(root,id);
  old.prepare("INSERT INTO frontdesk_switches VALUES(?,?,'legacy',1,0)").run(root,id);
  assert.deepEqual(frontdeskMode(old,root,id),{active:true,turn:"legacy",fullExecution:false});
  old.close();
  const catalog=new DatabaseSync(path.join(folder,"state_5.sqlite"));
  catalog.exec("CREATE TABLE threads(id,cwd,title)");
  for(const [key,title] of [[id,"聊天甲"],[other,"聊天乙"]])
    catalog.prepare("INSERT INTO threads VALUES(?,?,?)").run(key,folder,title);
  catalog.close(); writeFileSync(path.join(folder,"session_index.jsonl"),"");
  let routeId=id;
  let hooks = {status:"ready"};
  const inspect=cardModes({home:folder,readRoutes:()=>routeId ? [routeId] : [],checkHooks:async()=>hooks});
  const header={hwnd:1,title:"聊天甲",project:path.basename(folder)};
  const legacy=await inspect(header);
  assert.ok(legacy.active && !legacy.fullExecution);
  const full=await inspect(header,legacy.token,"fullExecution");
  assert.ok(full.active && full.fullExecution);
  const db=registry();
  try {
    const changed=db.prepare("SELECT MAX(changed_ms) AS ms FROM frontdesk_switches").get().ms;
    assert.ok(!modeAt(db,root,id,changed-1).fullExecution && modeAt(db,root,id,changed).fullExecution);
    const stale=await inspect(header,legacy.token,"fullExecution");
    assert.equal(stale.fullExecution,true);
    routeId=other;
    const b={...header,title:"聊天乙"};
    const otherOff=await inspect(b,stale.token,"fullExecution");
    assert.ok(!otherOff.active && !otherOff.fullExecution);
    const otherFull=await inspect(b,otherOff.token,"fullExecution");
    assert.ok(otherFull.active && otherFull.fullExecution);
    const off=await inspect(b,otherFull.token,"reception");
    assert.ok(!off.active && !off.fullExecution);
    const reopened=await inspect(b,off.token,"reception");
    assert.ok(reopened.active && !reopened.fullExecution);
    routeId=id;
    const again=await inspect(header);
    const delegate=await inspect(header,again.token,"fullExecution");
    assert.ok(delegate.active && !delegate.fullExecution);
    routeId=null;
    const titleMatch=await inspect(header,delegate.token,"reception");
    assert.ok(titleMatch.available && titleMatch.active && titleMatch.readOnly && !titleMatch.token);
    assert.ok(frontdeskMode(db,root,id).active);
    const unrecognized=await inspect({...header,title:"尚未收录"});
    assert.ok(!unrecognized.available && !unrecognized.hookState && !unrecognized.hint);
    routeId=id;
    hooks = {status:"action_required", checks:[{name:"登记本条消息",status:"disabled"}], hint:"设置 → Hooks"};
    const pending = await inspect(header);
    assert.equal(pending.active,true);
    assert.equal(pending.hookState,"action_required");
    assert.equal(pending.hookLabel,"Hooks 未启用");
    assert.deepEqual(pending.checks,hooks.checks);
    assert.match(pending.hint,/登记本条消息：未启用/);
    hooks={status:"unknown"};
    const unread=await inspect(header);
    assert.ok(unread.active && unread.hookState==="unknown" && !unread.hint.includes("设置"));
    writeFileSync(path.join(folder,".codex-global-state.json"),JSON.stringify({
      "local-projects": {alpha:{name:"个人项目",rootPaths:[folder]},beta:{name:"团队项目",rootPaths:[folder]}},
      "thread-project-assignments": {[id]:{projectKind:"local",projectId:"alpha"},[other]:{projectKind:"local",projectId:"beta"}}
    }));
    const renamed=await inspect({...header,project:"个人项目"});
    assert.ok(renamed.available && !renamed.readOnly && renamed.active);
    assert.equal((await inspect({...header,project:"团队项目"})).available,false);
    const button={hwnd:1,title:header.title,titleButton:true,project:""};
    const recognized=await inspect(button);
    assert.ok(recognized.active && recognized.token && !recognized.readOnly);
    routeId=other;
    const moved=await inspect(button,recognized.token,"reception");
    assert.ok(!moved.available && !moved.token && !moved.hookState);
    assert.ok(frontdeskMode(db,root,id).active);
    routeId=id;
    const recovered=await inspect(button,recognized.token,"reception");
    assert.ok(recovered.active && recovered.token !== recognized.token);
    const disabled=await inspect(button,recovered.token,"reception");
    assert.ok(disabled.available && !disabled.active && !frontdeskMode(db,root,id).active);
    assert.ok(!frontdeskMode(db,root,other).fullExecution);
  } finally { db.close(); }
});
test("a blank or remote route clears its own window; respect launch and event ordering", () => {
  const routes = new Map();
  const start = Date.UTC(2026,11,1);
  const log = (seconds,win,route) => new Date(start+seconds*1000).toISOString()+
    " info IAB_LIFECYCLE received browser sidebar owner sync ownerRoutePath="+route+" windowId="+win;
  updateRoutes(routes,[log(-1,3,"/local/"+id),log(1,1,"/local/"+id+"?hostId=local"),
    log(2,2,"/local/"+other),log(3,1,"/"),log(1,1,"/local/"+id)].join("\n"), start);
  assert.equal(routes.has("3"),false);
  assert.equal(routes.get("1").id,null);
  assert.equal(routes.get("2").id,other);
  updateRoutes(routes,log(4,2,"/local/"+other+"?hostId=remote"),start);
  assert.equal(routes.get("2").id,null);
});
test("prompt hook reads the card's mode for exactly this project and thread", async t => {
  const folder = mkdtempSync(path.join(tmpdir(),"agy-card-hook-"));
  const previous = process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA = folder;
  const db = registry(true);
  t.after(() => {
    db.close();
    if (previous === undefined) delete process.env.CODEX_AGY_DATA;
    else process.env.CODEX_AGY_DATA = previous;
    rmSync(folder,{recursive:true,force:true});
  });
  const root = await rootKey(folder);
  const input = {hook_event_name:"UserPromptSubmit",cwd:folder,session_id:id,turn_id:other,prompt:"hello"};
  assert.deepEqual(await route(input),{});
  const on = changeFrontdesk(db,root,id,true,"card-on",frontdeskMode(db,root,id));
  const pending = await route(input, async () => false);
  assert.match(JSON.stringify(pending), /文件 → 新建窗口/);
  assert.match(JSON.stringify(pending), /设置 → Hooks/);
  assert.match((await route(input,async () => true)).hookSpecificOutput.additionalContext,/直接调用 agy_submit/);
  assert.deepEqual(await route({...input,session_id:other}),{});
  assert.deepEqual(await route({...input,cwd:tmpdir()}),{});
  changeFrontdesk(db,root,id,false,"card-off",on);
  assert.match((await route(input)).hookSpecificOutput.additionalContext,/已关闭/);
});
