import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cardModes } from "../plugins/agy/overlay/chat-mode.mjs";
import { creditText, displayQuota } from "../plugins/agy/overlay/format.mjs";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { frontdeskMode, registry } from "../plugins/agy/lib/registry.mjs";
import { changeKiro, kiroMode, freezeKiro, recordKiroUsage } from "../plugins/agy/lib/kiro-state.mjs";
import { localKiroUsage } from "../plugins/agy/lib/quota.mjs";

const id="10000000-0000-4000-8000-000000000001";
const base={hwnd:12,pid:5,epoch:2,started:100,titleButton:true,title:"示例",documentRoute:"/local/"+id};
const options=[{id:"claude-sonnet-4.5",context:200000,multiplier:1.3},{id:"auto",context:null,multiplier:null}];
async function fixture(t) {
  const home=mkdtempSync(path.join(tmpdir(),"kiro-card-"));
  const old=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=home;
  const root=await rootKey(home);
  const db=registry(true);
  const catalog=new DatabaseSync(path.join(home,"state_5.sqlite"));
  catalog.exec("CREATE TABLE threads(id,cwd,title); CREATE TABLE projects(id,name); CREATE TABLE project_roots(project_id,position,path); INSERT INTO projects VALUES (1,'Example')");
  catalog.prepare("INSERT INTO threads VALUES(?,?,?)").run(id,home,base.title);
  catalog.prepare("INSERT INTO project_roots VALUES(1,0,?)").run(home);
  catalog.close();
  t.after(()=>{
    db.close();
    if(old===undefined) delete process.env.CODEX_AGY_DATA; else process.env.CODEX_AGY_DATA=old;
    rmSync(home,{recursive:true,force:true});
  });
  const state={db,root,probes:0,ready:true,account:"private-fixture",available:true,confirm:()=>true};
  const readRoutes=()=>[id];
  readRoutes.entries=()=>[{pending:true,client:"client-new-thread:"+id,window:"1",time:900}];
  state.read=async(prior,control,h=base)=>{
    const inspect=cardModes({
      home,readRoutes,prior:structuredClone(prior),
      checkHooks:async()=>({status:"ready",kiroReady:state.ready}),
      confirm:async()=>state.confirm(),
      probe:async()=>{
        state.probes++;
        return {available:state.available,authenticated:true,accountKey:state.account,models:options};
      },
    });
    try {
      const mode=await inspect(h,control ? prior?.token : null,control);
      assert.ok(!JSON.stringify(mode).includes("private-fixture"));
      return {...mode,binding:inspect.binding()};
    } finally { inspect.close(); }
  };
  return state;
}

test("Kiro card gates explicit selection, releases agy execution and binds only live account models",async t=>{
  const state=await fixture(t);
  const {read,db,root}=state;
  const first=await read();
  const agy=await read(first.binding,"fullExecution");
  assert.ok(agy.active && agy.fullExecution);
  state.ready=false;
  const oldHooks=await read(agy.binding,"kiro");
  assert.match(oldHooks.warning,/Hooks/);
  assert.equal(state.probes,0);
  state.ready=true;
  state.available=false;
  const absent=await read(oldHooks.binding,"kiro");
  assert.match(absent.warning,/Kiro CLI/);
  assert.ok(frontdeskMode(db,root,id).fullExecution);
  state.available=true;
  const kiro=await read(absent.binding,"kiro");
  assert.ok(kiro.active && kiro.kiro && !kiro.fullExecution);
  assert.ok(!frontdeskMode(db,root,id).active);
  assert.equal(kiro.model,options[0].id);
  assert.match(kiro.models[0].label,/200K · 1\.3×/);
  assert.equal(kiroMode(db,root,id).accountKey,state.account);
  assert.ok((await read(agy.binding,"kiro")).stale);
  assert.deepEqual((await read(kiro.binding)).models,kiro.models);
  assert.equal(state.probes,2);
  const invalid=await read(kiro.binding,"kiroModel:replaced");
  assert.match(invalid.warning,/模型/);
  assert.equal(kiroMode(db,root,id).model,kiro.model);
  const full=await read(invalid.binding,"kiroFull");
  assert.ok(full.fullExecution);
  const model=await read(full.binding,"kiroModel:auto");
  assert.equal(model.model,"auto");
  assert.ok(model.fullExecution);
  state.account="someone-else";
  const other=await read(model.binding,"kiroModels");
  assert.match(other.warning,/账号/);
  assert.deepEqual(other.models,[]);
  const probes=state.probes;
  state.ready=false;
  const revoke=await read(other.binding,"kiroFull");
  assert.ok(!revoke.fullExecution && revoke.kiro);
  const off=await read(revoke.binding,"kiro");
  assert.ok(!off.active && !off.fullExecution);
  assert.equal(state.probes,probes);
  state.ready=true;
  const reopen=await read(off.binding,"kiro");
  assert.ok(reopen.kiro && reopen.model==="auto");
  const switched=await read(reopen.binding,"reception");
  assert.ok(switched.active && !switched.kiro && !switched.fullExecution);
  assert.ok(!kiroMode(db,root,id).active);
});

test("a foreground change or concurrent write during Kiro validation invalidates the pending click",async t=>{
  const state=await fixture(t);
  const {read,db,root}=state;
  const first=await read();
  state.confirm=()=>state.probes===0;
  assert.ok(!(await read(first.binding,"kiro")).available);
  assert.ok(!kiroMode(db,root,id).active);
  state.confirm=()=>{
    changeKiro(db,root,id,{active:true,model:"auto",accountKey:"different"});
    return true;
  };
  assert.ok(!(await read(first.binding,"kiro")).available);
  assert.equal(kiroMode(db,root,id).accountKey,"different");
});

test("Kiro drafts require a project, never inherit full execution and preserve model choice",async t=>{
  const state=await fixture(t);
  const h={...base,title:"",newChat:true,documentRoute:"/"};
  const unknown=await state.read(null,null,h);
  assert.match((await state.read(unknown.binding,"kiro",h)).warning,/项目/);
  assert.equal(state.probes,0);
  const header={...h,project:"Example",macOS:true,macWindowCount:1,documentRoute:null};
  const read=(previous,control)=>state.read(previous?.binding,control,header);
  const agy=await read(await read(),"fullExecution");
  const kiro=await read(agy,"kiro");
  assert.ok(kiro.kiro && !kiro.fullExecution);
  const full=await read(kiro,"kiroFull");
  assert.ok(full.fullExecution);
  const model=await read(full,"kiroModel:auto");
  assert.ok(model.fullExecution && model.model==="auto");
  const back=await read(model,"reception");
  assert.ok(back.active && !back.kiro && !back.fullExecution);
});

test("local costs stay scoped, preserve missing values and never become a subscription percentage",async t=>{
  const {db,root,read}=await fixture(t);
  assert.equal(localKiroUsage(),null);
  for (const [turn,chat,credits] of [["a",id,0.00001],["b",id,0.2],["c","other",1]]) {
    const key=[root,chat,turn];
    freezeKiro(db,key,"once",{model:"auto",accountKey:"account"});
    db.prepare("UPDATE kiro_turns SET calls=1,sid='fixture' WHERE turn=?").run(turn);
    recordKiroUsage(db,key,1,{sessionId:"fixture",turnId:turn,index:0,credits});
  }
  assert.equal(localKiroUsage(null,null),null);
  assert.equal(localKiroUsage(root,"missing"),null);
  const local=localKiroUsage();
  assert.ok(local.scope==="local" && local.credits>1);
  const usage=localKiroUsage(root,id);
  assert.ok(usage.scope==="thread" && usage.credits<1 && usage.turnCredits===0.2);
  const shown=displayQuota({kiro:usage,providers:[]});
  assert.equal(shown.kiro,(await read()).credits);
  assert.match(shown.kiro,/本聊天累计/);
  assert.ok(!shown.kiro.includes("%"));
  assert.match(creditText({turnCredits:0.00001,credits:null,incomplete:true}),/<0\.0001.*已知 未返回/);
});
