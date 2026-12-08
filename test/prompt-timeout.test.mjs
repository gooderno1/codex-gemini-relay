import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { watchSilence, quietPeriod } from "../plugins/agy/lib/prompt-wait.mjs";
import { beginNative, waitNative, cancelAllNative } from "../plugins/agy/lib/native-dispatch.mjs";
import { renewLease } from "../plugins/agy/lib/registry.mjs";
import { Rpc } from "../plugins/agy/lib/process.mjs";

test("only uninterrupted silence prompts a decision, which may be deferred or repeated", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const choices = [], stops = [];
  const watch = watchSilence("fixture",error=>stops.push(error.message), {decide:(_label,signal)=>{
    const answer = Promise.withResolvers();
    choices.push({signal,answer});
    return answer.promise;
  }});
  t.after(watch.clear);
  for (let n=0;n<8;n++) {
    t.mock.timers.tick(quietPeriod-1);
    watch.activity();
  }
  assert.equal(choices.length,0);
  t.mock.timers.tick(quietPeriod);
  t.mock.timers.tick(24*3600_000);
  assert.equal(choices.length,1);
  assert.equal(stops.length,0);
  choices[0].answer.resolve(true);
  await flush();
  t.mock.timers.tick(quietPeriod);
  assert.equal(choices.length,2);
  watch.activity();
  assert.ok(choices[1].signal.aborted);
  choices[1].answer.resolve(false);
  await flush();
  assert.equal(stops.length,0);
  t.mock.timers.tick(quietPeriod);
  choices[2].answer.resolve(false);
  await flush();
  assert.equal(stops.length,1);
  assert.match(stops[0],/取消/);
});

test("taking the final reply dismisses an unanswered reminder", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const answer=Promise.withResolvers();
  let dialog;
  const watch=watchSilence("fixture",()=>assert.fail("stale stop"),{decide:(_,signal)=>{
    dialog=signal; return answer.promise;
  }});
  t.mock.timers.tick(quietPeriod);
  watch.clear();
  assert.ok(dialog.aborted);
  answer.resolve(false);
  await flush();
});

test("bounded MCP waits keep one operation alive and preserve its reply between polls", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const meta={threadId:"here",turnId:"now"};
  let starts=0;
  const done=Promise.withResolvers();
  const first=beginNative(meta,()=>{ starts++; return done.promise; });
  t.mock.timers.tick(60_000);
  const {waitId}=await first;
  assert.ok(waitId);
  assert.throws(()=>waitNative({...meta,threadId:"elsewhere"},waitId));
  assert.throws(()=>waitNative({...meta,turnId:"later"},waitId));
  for(let n=0;n<20;n++) {
    const next=waitNative(meta,waitId);
    t.mock.timers.tick(60_000);
    assert.equal((await next).waitId,waitId);
  }
  done.resolve({kind:"message",text:"one"});
  await flush();
  assert.deepEqual(await waitNative(meta,waitId),{kind:"message",text:"one"});
  assert.throws(()=>waitNative(meta,waitId));
  assert.equal(starts,1);
});

test("transport disconnect cancels an in-flight task between polls",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const meta={threadId:"disconnect",turnId:"now"};
  const first=beginNative(meta,(_dispatch,signal)=>new Promise(resolve=>{
    signal.addEventListener("abort",()=>resolve({kind:"notice",text:"stopped"}),{once:true});
  }));
  await flush();
  t.mock.timers.tick(60_000);
  const {waitId}=await first;
  cancelAllNative();
  assert.equal((await waitNative(meta,waitId)).text,"stopped");
});

test("only a still-live owner can renew the chat lease beyond its old limit",t=>{
  t.mock.timers.enable({apis:["Date"],now:10_000});
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec("CREATE TABLE sessions(root,thread,lease,until_ms INTEGER); INSERT INTO sessions VALUES('r','t','owner',20000)");
  for(let i=0;i<40;i++) {
    assert.equal(renewLease(db,"r","t","other"),false);
    assert.ok(renewLease(db,"r","t","owner"));
    t.mock.timers.tick(60_000);
  }
  t.mock.timers.tick(900_000);
  assert.equal(renewLease(db,"r","t","owner"),false);
});

test("an unbounded prompt ends on protocol EOF even if the subprocess still lives",async t=>{
  const rpc=new Rpc(process.execPath,["-e","process.stdin.resume()"],process.cwd());
  t.after(()=>rpc.close());
  const pending=rpc.request("session/prompt",{sessionId:"fixture"},null);
  rpc.child.stdout.push(null);
  await assert.rejects(pending,/Protocol output closed/);
});

test("a quiet prompt continues once, then sends ACP cancel and exits before the pending write",async t=>{
  const cwd=await mkdtemp(path.join(tmpdir(),"agy-cancel-"));
  const child=path.join(cwd,"fixture.cjs");
  await writeFile(child,`
    const fs=require("fs");
    const lines=require("readline").createInterface({input:process.stdin});
    let write;
    lines.on("line",line=>{
      const m=JSON.parse(line);
      if(m.method==="session/prompt") {
        fs.appendFileSync("events","started\\n");
        write=setTimeout(()=>fs.writeFileSync("late","unexpected"),2000);
      } else if(m.method==="session/cancel") {
        fs.appendFileSync("events","cancelled\\n");
        clearTimeout(write);
      } else console.log(JSON.stringify({id:m.id,result:{sessionId:"fixture"}}));
    });`);
  const original = name=>new URL("../plugins/agy/lib/"+name,import.meta.url).href;
  const substitutes = {
    "./process.mjs": `import {Rpc as Client} from ${JSON.stringify(original("process.mjs"))};
      export const executable=()=>process.execPath;
      export class Rpc extends Client {constructor(bin,args,cwd,opts){super(bin,[${JSON.stringify(child)}],cwd,opts)}}`,
    "./prompt-wait.mjs": `import {watchSilence as watch} from ${JSON.stringify(original("prompt-wait.mjs"))};
      let choices=0; export const watchSilence=(label,stop)=>watch(label,stop,{interval:100,decide:async()=>++choices===1});`,
    "node:os": "export const homedir=()=>"+JSON.stringify(cwd),
  };
  const hooks=registerHooks({resolve(s,c,next){
    if(c.parentURL?.endsWith("antigravity.mjs?cancel-test") && Object.hasOwn(substitutes,s))
      return {url:"data:text/javascript,"+encodeURIComponent(substitutes[s]),shortCircuit:true};
    return next(s,c);
  }});
  t.after(()=>hooks.deregister());
  const {openAgy}=await import("../plugins/agy/lib/antigravity.mjs?cancel-test");
  const agy=await openAgy(cwd);
  t.after(()=>agy.close());
  await assert.rejects(agy.ask([{type:"text",text:"fixture"}],3500),/已取消/);
  await agy.close();
  assert.equal(await readFile(path.join(cwd,"events"),"utf8"),"started\ncancelled\n");
  await assert.rejects(readFile(path.join(cwd,"late")),{code:"ENOENT"});
});
