import test from "node:test";
import assert from "node:assert/strict";
import {appendFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {recognitionQueue} from "../plugins/agy/overlay/recognition.mjs";
import {cardModes, macBoardRoutes, routeReader} from "../plugins/agy/overlay/chat-mode.mjs";
import {rootKey} from "../plugins/agy/lib/history.mjs";
import {registry, frontdeskMode} from "../plugins/agy/lib/registry.mjs";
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
  // Node runs t.after handlers in registration order. Release all open
  // readers before removing their SQLite files (required on Windows).
  const readers = [inspect];
  t.after(()=>{
    for (const reader of readers) reader.close();
    if(previous === undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=previous;
    rmSync(home,{recursive:true,force:true});
  });
  return {home,inspect,readers};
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

test("Mac foreground identity rejects missing and excess routes, title-only matches and stale A-B-A callbacks", async t => {
  const {home,readers} = catalog(t);
  const catalogDb = new DatabaseSync(path.join(home,"state_5.sqlite"));
  catalogDb.prepare("UPDATE threads SET title='不同' WHERE id=?").run(ids[1]);
  readers.push(catalogDb);
  const mac = {macOS:true,macWindowCount:1,pid:12,started:100,hwnd:"main",epoch:3,
    title:"同名",titleButton:true,canDock:true};
  const local = {window:"1",time:500,id:ids[0]};
  let entries = [local], duringConfirm = () => true;
  const readRoutes = () => entries.map(row=>row.id).filter(Boolean);
  readRoutes.entries = () => entries;
  const inspect = cardModes({home,readRoutes,checkHooks:async()=>({status:"ready"}),
    confirm:async()=>duringConfirm()});
  readers.push(inspect);
  const first = await inspect(mac);
  assert.ok(first.available && first.canDock && first.token);
  const invalid = [{macWindowCount:2},{started:700},{pid:0},{documentRoute:"/local/"+ids[0]}];
  for (const change of invalid) assert.ok(!(await inspect({...mac,...change})).available);
  for (const routes of [[],[{...local,id:null}],[local,{...local,window:"2",id:ids[1]}]]) {
    entries = routes;
    assert.ok(!(await inspect(mac)).token);
  }
  entries = [local];
  const old = await inspect(mac);
  entries = [{...local,time:501}];
  const stale = await inspect(mac,old.token,"reception");
  assert.ok(stale.stale && !stale.active);
  duringConfirm = () => { entries = [{...local,time:502}]; return true; };
  assert.ok(!(await inspect(mac,stale.token,"fullExecution")).available);
  duringConfirm = () => true;
  const fresh = await inspect({...mac,canDock:false});
  assert.ok(!fresh.active && !fresh.canDock);
  const enabled = await inspect(mac,fresh.token,"reception");
  assert.ok(enabled.active && !enabled.fullExecution);
  catalogDb.prepare("UPDATE threads SET title='同名' WHERE id=?").run(ids[1]);
  assert.ok(!(await inspect(mac,enabled.token,"fullExecution")).available);
});


test("Mac requires explicit window removal and a newer owner sync before enabling the remaining chat",async t=>{
  const {home,readers}=catalog(t);
  const db=new DatabaseSync(path.join(home,"state_5.sqlite"));
  db.prepare("UPDATE threads SET title='第二条' WHERE id=?").run(ids[1]);
  db.close();
  const started=Date.now()-60000;
  const mac={macOS:true,macWindowCount:1,hwnd:"main",pid:481,started,title:"同名",titleButton:true,epoch:1};
  const dir=path.join(home,...new Date(started).toISOString().slice(0,10).split("-"));
  mkdirSync(dir,{recursive:true});
  const log=path.join(dir,"desktop-481-t0-a.log"), rotated=path.join(dir,"desktop-481-t0-b.log");
  const event=(ms,body)=>new Date(started+ms).toISOString()+" info IAB_LIFECYCLE "+body+"\n";
  const sync=(ms,w)=>event(ms,"received browser sidebar owner sync ownerRoutePath=/local/"+ids[w-1]+" windowId="+w);
  const close=(ms,w)=>event(ms,"removed browser session window windowId="+w)
    .replace(" info "," info [browser-session-registry] ");
  let onConfirm=()=>true;
  const readRoutes=macBoardRoutes(home);
  const inspect=cardModes({home,readRoutes,confirm:async()=>onConfirm(),checkHooks:async()=>({status:"ready"})});
  readers.push(inspect);
  const blocked=async (header,reason)=>{
    const mode=await inspect(header);
    assert.ok(!mode.available && !mode.token);
    assert.match(mode.label,reason);
  };
  await blocked(mac,/未收到/);
  writeFileSync(log,sync(1,1));
  await blocked({...mac,macWindowCount:2},/窗口|切换/);
  await blocked({...mac,title:"其他标题"},/标题或项目/);
  const original=await inspect(mac);
  assert.ok(original.token);
  appendFileSync(rotated,sync(2,2)+sync(3,1));
  writeFileSync(path.join(dir,"desktop-1481-t0-a.log"),close(4,2));
  appendFileSync(log,close(-1,2)+close(4,2).replace("browser-session-registry","other"));
  await blocked(mac,/多个窗口/);
  appendFileSync(log,close(4,2).trimEnd());
  await blocked(mac,/多个窗口/);
  appendFileSync(log,"\n");
  await blocked(mac,/未收到/);
  appendFileSync(log,sync(4,1));
  await blocked(mac,/未收到/);
  appendFileSync(log,sync(5,1));
  // A worker re-reading all files sees the close before the older second
  // window's route. File order must never resurrect that window.
  assert.deepEqual(macBoardRoutes(home)(mac),[ids[0]]);
  assert.deepEqual(routeReader(home)(mac).sort(),ids);
  assert.ok((await inspect(mac,original.token,"reception")).stale);
  const fresh=await inspect(mac);
  assert.ok(fresh.token && !fresh.active);
  const enabled=await inspect(mac,fresh.token,"reception");
  assert.ok(enabled.active);
  onConfirm=()=>{appendFileSync(rotated,close(6,1));return true;};
  assert.ok(!(await inspect(mac,enabled.token,"fullExecution")).available);
  await blocked(mac,/未收到/);
  assert.deepEqual(macBoardRoutes(home)(mac),[]);
  assert.deepEqual(readRoutes({...mac,pid:482}),[]);
  const saved=registry(true);
  readers.push(saved);
  assert.equal(saved.prepare("SELECT count(*) AS n FROM frontdesk_switches").get().n,1);
});

test("Mac focused document distinguishes namesakes only with a unique matching local log entry",async t=>{
  const {home,readers}=catalog(t);
  const mac={macOS:true,macWindowCount:2,pid:51,started:100,epoch:1,titleButton:true,
    project:path.basename(home),title:"同名",canDock:true};
  const windows=ids.map((id,i)=>({...mac,hwnd:"native-"+i,macFocusID:"focus-"+i,macDocumentRoute:"/local/"+id}));
  const routes=ids.map((id,i)=>({id,window:String(17+i),time:501+i}));
  let entries=routes, confirm=()=>true;
  const readRoutes=()=>entries.map(row=>row.id);
  readRoutes.entries=()=>entries;
  const inspect=cardModes({home,readRoutes,confirm:async()=>confirm(),checkHooks:async()=>({status:"ready"})});
  const db=registry(true), root=await rootKey(home);
  readers.push(inspect,db);
  const [left,right]=windows;
  async function reject(h) {
    const mode=await inspect(h);
    assert.ok(!mode.available && !mode.token && !inspect.binding());
  }
  await reject({...mac,hwnd:left.hwnd});
  for (const change of [{title:"其他标题"},{project:"其他项目"},{documentRoute:left.macDocumentRoute},
    {macWindowCount:0},{macWindowCount:-1},{macWindowCount:1.5},{macWindowCount:"2"},{hwnd:""}])
    await reject({...left,...change});
  entries=[routes[1]];
  await reject(left);
  assert.ok((await inspect(right)).token);
  entries=[routes[0],{...routes[1],id:ids[0]}];
  await reject(left);
  entries=routes;
  const old=await inspect(left);
  assert.ok(old.token && old.canDock && !old.active);
  assert.equal(inspect.binding().id,ids[0]);
  assert.ok((await inspect(right,old.token,"fullExecution")).stale);
  assert.equal(inspect.binding().id,ids[1]);
  for (const change of [{hwnd:"recreated"},{macFocusID:"focus-after-return"},{macWindowCount:3}]) {
    const before=await inspect(left);
    assert.ok((await inspect({...left,...change},before.token,"fullExecution")).stale);
  }
  for (const changed of [()=>false,()=>{entries=[routes[0],{...routes[1],id:ids[0]}];return true;},
    ()=>{entries=[{...routes[0],time:503},routes[1]];return true;}]) {
    entries=routes;
    confirm=changed;
    const before=await inspect(left);
    assert.ok(before.token);
    assert.ok(!(await inspect(left,before.token,"reception")).available);
    assert.equal(db.prepare("SELECT count(*) AS n FROM frontdesk_switches").get().n,0);
  }
  entries=routes;
  confirm=()=>true;
  const fresh=await inspect(right);
  assert.ok((await inspect(right,fresh.token,"reception")).active);
  assert.ok(!(await inspect(left)).active);
  assert.ok(!frontdeskMode(db,root,ids[0]).active && frontdeskMode(db,root,ids[1]).active);
  assert.equal(db.prepare("SELECT count(*) AS n FROM frontdesk_switches").get().n,1);
});

test("Mac rejects malformed direct routes instead of falling back to an otherwise unique title",async t=>{
  const {home,readers}=catalog(t);
  const db=new DatabaseSync(path.join(home,"state_5.sqlite"));
  db.prepare("UPDATE threads SET title='其他' WHERE id=?").run(ids[1]);
  db.close();
  const mac={macOS:true,macWindowCount:2,pid:51,started:100,epoch:1,titleButton:true,
    project:path.basename(home),title:"同名",hwnd:"left"};
  const rows=ids.map((id,i)=>({id,window:String(4+i),time:501+i}));
  let entries=rows;
  const readRoutes=()=>entries.map(row=>row.id);
  readRoutes.entries=()=>entries;
  const inspect=cardModes({home,readRoutes,confirm:async()=>true,checkHooks:async()=>({status:"ready"})});
  readers.push(inspect);
  const fallback=await inspect(mac);
  assert.ok(fallback.token);
  const good="/local/"+ids[0];
  assert.ok((await inspect({...mac,macDocumentRoute:good},fallback.token,"reception")).stale);
  for (const macDocumentRoute of [good+"?hostId=local",good+"?hostId=remote",good+"#extra","app://-"+good,
    "/settings/.."+good,good+"/",good+"\n","/local/client-new-thread:"+ids[0],"/local/"+ids[1],42,{}]) {
    const mode=await inspect({...mac,macDocumentRoute});
    assert.ok(!mode.token && !mode.available,JSON.stringify(macDocumentRoute));
  }
  for (const ambiguous of [[rows[0]],[rows[0],{...rows[1],id:ids[0]}],[...rows,{...rows[1],window:"6"}]]) {
    entries=ambiguous;
    assert.ok(!(await inspect(mac)).token);
  }
});

test("Mac never mistakes an unindexed foreground chat for a local namesake, or applies a click after a rename", async t=>{
  const {home,readers}=catalog(t);
  const db=new DatabaseSync(path.join(home,"state_5.sqlite"));
  db.exec("ALTER TABLE threads ADD COLUMN name TEXT; ALTER TABLE threads ADD COLUMN project_id INT;"+
    "CREATE TABLE projects(id PRIMARY KEY, name); INSERT INTO projects VALUES(1,'Alpha'),(2,'Beta')");
  for (const [i,id] of ids.entries())
    db.prepare("UPDATE threads SET name='Report',project_id=? WHERE id=?").run(i+1,id);
  const h={macOS:true,macWindowCount:2,hwnd:"native",pid:50,started:100,epoch:1,
    title:"Report",project:"Alpha",titleButton:true};
  const entries=ids.map((id,i)=>({id,window:String(7+i),time:101+i}));
  const readRoutes=()=>entries.map(r=>r.id);
  readRoutes.entries=()=>entries;
  let during=()=>{};
  const inspect=cardModes({home,readRoutes,checkHooks:async()=>({status:"ready"}),confirm:async()=>{during();return true;}});
  const state=registry(true);
  readers.push(db,inspect,state);
  for (const id of [null,"10000000-0000-4000-8000-000000000003"]) {
    entries[1].id=id;
    assert.ok(!(await inspect(h)).available);
    assert.ok((await inspect({...h,macDocumentRoute:"/local/"+ids[0]})).token);
  }
  entries[1].id=ids[1];
  const first=await inspect(h);
  assert.ok(first.token);
  during=()=>db.prepare("UPDATE projects SET name='Alpha' WHERE id=2").run();
  assert.ok(!(await inspect(h,first.token,"reception")).available);
  assert.ok(!(await inspect(h)).token);
  db.prepare("UPDATE threads SET name='Other' WHERE id=?").run(ids[1]);
  const unique=await inspect(h);
  assert.ok(unique.token);
  during=()=>db.prepare("UPDATE threads SET name='Report' WHERE id=?").run(ids[1]);
  assert.ok(!(await inspect(h,unique.token,"fullExecution")).available);
  assert.equal(state.prepare("SELECT count(*) AS n FROM frontdesk_switches").get().n,0);
});

for (const windows of [1,2]) test("Mac "+windows+"-window switching across same-title projects rejects 100 cross-project clicks and 100 replays", async t => {
  const {home,readers} = catalog(t);
  const catalogDb = new DatabaseSync(path.join(home,"state_5.sqlite"));
  const paths = ["甲","乙"].map(name=>path.join(home,name));
  for (const [i,dir] of paths.entries()) {
    mkdirSync(dir);
    catalogDb.prepare("UPDATE threads SET cwd=? WHERE id=?").run(dir,ids[i]);
  }
  catalogDb.close();
  const roots = await Promise.all(paths.map(dir=>rootKey(dir)));
  const db = registry(true);
  readers.push(db);
  const started = Date.now()-10000;
  const dir = path.join(home,...new Date(started).toISOString().slice(0,10).split("-"));
  mkdirSync(dir,{recursive:true});
  const mac = {macOS:true,macWindowCount:windows,pid:317,started,title:"同名",titleButton:true};
  function sync(i,epoch,window) {
    const stamp = new Date(started+epoch).toISOString();
    appendFileSync(path.join(dir,"desktop-317-t0-test.log"),
      stamp+" info IAB_LIFECYCLE received browser sidebar owner sync ownerRoutePath=/local/"+ids[i]+" windowId="+window+"\n");
  }
  // Changing focus alone need not emit a navigation. The newest route belongs
  // to window 52 throughout, and AX handles never equal Electron window IDs.
  if (windows===2) {sync(0,1,51);sync(1,2,52);}
  function select(i,epoch) {
    if (windows===1) sync(i,epoch,51);
    return {...mac,hwnd:windows===1 ? "main":"native-"+i,project:path.basename(paths[i]),epoch};
  }
  // Each native-data.mjs request starts a new worker. Resume only the private
  // binding from its predecessor, with a fresh log reader and catalog lookup.
  async function request(header,prior,control) {
    const inspect = cardModes({home,prior,readRoutes:macBoardRoutes(home),confirm:async()=>true,
      checkHooks:async()=>({status:"ready"})});
    try {
      const mode = await inspect(header,prior?.token,control);
      return {mode,prior:inspect.binding()};
    } finally { inspect.close(); }
  }
  const snapshot = () => ids.map((id,i)=>frontdeskMode(db,roots[i],id));
  let header = select(0,1);
  for (let n=1;n<=100;n++) {
    const next = n%2, control = n%4<2 ? "reception" : "fullExecution";
    const before = snapshot(), old = await request(header);
    assert.equal(old.prior.root,roots[1-next]);
    header = select(next,n+1);
    assert.ok((await request(header,old.prior,control)).mode.stale);
    assert.deepEqual(snapshot(),before);
    const fresh = await request(header);
    assert.equal(fresh.prior.root,roots[next]);
    assert.equal(fresh.prior.id,ids[next]);
    assert.equal(fresh.prior.routeWindow,String(51+(windows===1 ? 0:next)));
    const changed = await request(header,fresh.prior,control);
    const after = snapshot();
    assert.ok(changed.mode.available && !changed.mode.stale);
    assert.notEqual(after[next].turn,before[next].turn);
    assert.deepEqual(after[1-next],before[1-next]);
    assert.ok((await request(header,fresh.prior,control)).mode.stale);
    assert.deepEqual(snapshot(),after);
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM frontdesk_switches").get().n,100);
  assert.equal(db.prepare("SELECT count(*) AS n FROM frontdesk_modes").get().n,2);
});
