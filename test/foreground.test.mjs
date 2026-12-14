import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {recognitionQueue} from "../plugins/agy/overlay/recognition.mjs";
import {cardModes} from "../plugins/agy/overlay/chat-mode.mjs";
import {hookStatus} from "../plugins/agy/lib/routing.mjs";

const ids=["10000000-0000-4000-8000-000000000001","10000000-0000-4000-8000-000000000002"];
function catalog(t) {
  const home=mkdtempSync(path.join(tmpdir(),"relay-foreground-"));
  const previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=home;
  const db=new DatabaseSync(path.join(home,"state_5.sqlite"));
  db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT)");
  const add=db.prepare("INSERT INTO threads VALUES(?,?,?)");
  for (const id of ids) add.run(id,home,"同名");
  db.close();
  const inspect=cardModes({home,checkHooks:async()=>({status:"ready"})});
  t.after(()=>{
    inspect.close();
    if(previous === undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
    rmSync(home,{recursive:true,force:true});
  });
  return {home,inspect};
}
function header(i=0,epoch=1) {
  return {pid:1,started:1,hwnd:1,epoch,titleButton:true,title:"同名",documentRoute:"/local/"+ids[i]};
}

test("only the newest read is queued, and a late hook result cannot repaint the active chat",async () => {
  const started=[],out=[];
  let finish,release;
  const request=recognitionQueue(async (h,token,control,ch)=>{
    started.push(h);
    if(h==="A") await new Promise(resolve=>{release=resolve});
    if(h==="C") ch.finish=new Promise(resolve=>{finish=resolve});
    return {label:h};
  },r=>out.push(r));
  request({sequence:1,header:"A"});
  request({sequence:2,header:"B"});
  request({sequence:3,header:"C"});
  release();
  await delay(45);
  assert.deepEqual(started,["A","C"]);
  assert.equal(out.length,1);
  assert.ok(out[0].partial && out[0].sequence===3);
  request({sequence:4,header:"D"});
  finish({label:"late"});
  await delay(5);
  assert.deepEqual(out.map(r=>r.cardMode.label),["C","D"]);
});

test("200 stale clicks cannot cross identity, process, window or A to B to A switch epochs",async t=>{
  const {home,inspect}=catalog(t);
  for(let i=0;i<200;i++) {
    const first=header(0,i);
    const target=[header(1,i),header(0,i+1),{...first,pid:9},{...first,hwnd:22},{...first,started:9}][i%5];
    const mode=await inspect(first);
    assert.ok(mode.token && !mode.active);
    const result=await inspect(target,mode.token,i%2?"reception":"fullExecution");
    assert.ok(result.stale && !result.active && !result.fullExecution && result.token!==mode.token);
  }
  const ready=await inspect(header());
  assert.equal((await inspect(header(),ready.token,"reception")).active,true);
  assert.equal((await inspect(header(1))).active,false);
});

test("foreground registration and title changes are observed without trusting stale or remote routes",async t=>{
  const {home,inspect}=catalog(t);
  const changed={...header(),title:"新标题"};
  assert.equal((await inspect(changed)).available,false);
  writeFileSync(path.join(home,"session_index.jsonl"),JSON.stringify({id:ids[0],thread_name:"新标题"})+"\n");
  assert.ok((await inspect(changed)).token);
  assert.ok(!(await inspect(header())).available);
  assert.ok(!(await inspect({...changed,documentRoute:changed.documentRoute+"?hostId=remote"})).token);
});

test("a project picker verifies the primary root before a title, without granting any chat operation",async t=>{
  const {home}=catalog(t);
  const db=new DatabaseSync(path.join(home,"state_5.sqlite"));
  db.exec("CREATE TABLE projects (id,name); CREATE TABLE project_roots (project_id,position,path)");
  const add=db.prepare("INSERT INTO project_roots VALUES(?,?,?)");
  db.prepare("INSERT INTO projects VALUES(1,?)").run("Example");
  add.run(1,1,tmpdir());
  add.run(1,0,home);
  const calls=[];
  const inspect=cardModes({home,checkHooks:async(root,_,refresh)=>{
    calls.push({root,refresh});
    return {status:"ready"};
  }});
  try {
    const draft={newChat:true,title:"",project:"example",hwnd:2,documentRoute:"/"};
    const first=await inspect(header());
    assert.ok(first.token);
    const before=await inspect(draft,first.token,"fullExecution");
    assert.ok(before.newChat && !before.available && !before.token && !before.fullExecution);
    assert.equal(before.hookState,"ready");
    assert.equal(calls[0].root,calls[1].root);
    await inspect({...draft,documentRoute:"/local/client-new-thread:"+ids[1]},null,"refreshHooks");
    assert.equal(calls[2].refresh,true);
    const empty=await inspect({...draft,project:""});
    assert.ok(empty.newChat && !empty.hookState);
    for (const invalid of [{newChat:false},{documentRoute:"/?hostId=remote"},{documentRoute:"/local/"+ids[0]},
        {documentRoute:"/settings"},{project:"Missing"}]) {
      const result=await inspect({...draft,...invalid});
      assert.ok(!result.available && !result.token && !result.hookState);
    }
    db.exec("INSERT INTO projects VALUES(2,'Example')");
    add.run(2,0,tmpdir());
    const collision=await inspect(draft);
    assert.ok(collision.projectUnverified && !collision.hookState && !collision.token);
    assert.equal(calls.length,3);
    const after=await inspect(header(),first.token,"reception");
    assert.ok(after.stale && !after.active && !after.fullExecution && after.token!==first.token);
  } finally {inspect.close();db.close();}
});

test("legacy project names resolve only for a visible unique picker, never a global last selection",async t=>{
  const {home,inspect}=catalog(t);
  const draft={newChat:true,title:"",project:"Local"};
  const project={name:"Local",rootPaths:[home]};
  const save=projects=>writeFileSync(path.join(home,".codex-global-state.json"),
    JSON.stringify({"local-projects":projects,"selected-project":{type:"local",projectId:"a"}}));
  save({a:project});
  assert.equal((await inspect({...draft,project:""})).hookState,undefined);
  assert.equal((await inspect(draft)).hookState,"ready");
  save({a:project,b:project});
  assert.ok((await inspect(draft)).projectUnverified);
});

test("hook cache coalesces pending work by project, manual refresh wins even if the old probe resolves last",async()=>{
  let calls=0,resolve;
  const slow={request:()=>{calls++;return new Promise(r=>{resolve=r})}};
  const first=hookStatus("root-A",slow);
  const shared=hookStatus("root-A",slow);
  const ok={request:async()=>({data:[{hooks:["userPromptSubmit","preToolUse","stop"].map(eventName=>({
    pluginId:"agy-hooks@codex-agy-local",enabled:true,trustStatus:"trusted",eventName
  }))}]})};
  assert.equal((await hookStatus("root-B",ok)).status,"ready");
  assert.equal((await hookStatus("root-A",ok,true)).status,"ready");
  resolve({data:[{hooks:[]}]});
  await Promise.all([first,shared]);
  assert.equal((await hookStatus("root-A",slow)).status,"ready");
  assert.equal((await hookStatus("root-B",slow)).status,"ready");
  assert.equal(calls,1);
});
