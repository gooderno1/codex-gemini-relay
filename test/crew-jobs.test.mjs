import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dispatchCrew, runCrewJob, crewCommand } from "../plugins/agy/lib/crew-jobs.mjs";
import { verifyCrew,crewCheckpoint } from "../plugins/agy/lib/crew-runtime.mjs";

const model="qwen3-coder-next";
const options={root:"checkout-A",thread:"chat-A",turn:"turn-A",hash:"message-A",action:"run",task:"Review fixture 12+3"};
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"relay-test-crew-"));
  const prev=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=dir;
  t.after(()=>{
    if (prev===undefined) delete process.env.CODEX_AGY_DATA;
    else process.env.CODEX_AGY_DATA=prev;
    rmSync(dir,{recursive:true,force:true});
  });
  return dir;
}
const status = patch=>crewCommand({...options,action:"status",...patch});

test("one claim per original turn, scoped to project and chat, no status replay",async t=>{
  fixture(t);
  const launched=[];
  const submit = (patch={})=>dispatchCrew({...options,...patch},async (...args)=>{ launched.push(args); });
  const [initial,duplicate] = await Promise.all([submit(),submit()]);
  assert.equal(initial.status,"queued");
  assert.match(initial.jobId,/^crew-[a-f0-9]{16}$/);
  assert.equal(duplicate.jobId,initial.jobId);
  assert.equal(launched.length,1);
  for (const patch of [{task:"changed"},{model:"auto"},{hash:"forged"}])
    assert.equal((await submit(patch)).status,"failed");
  const [id,input] = launched[0];
  let calls=0;
  const execute=async (_row,task)=>{
    calls++;
    assert.equal(task,options.task);
    return {status:"succeeded",answer:"FIFTEEN",credits:0.045,runId:"a".repeat(16)};
  };
  await runCrewJob(id,{...input,task:"untrusted"},execute);
  await Promise.all([runCrewJob(id,input,execute),runCrewJob(id,input,execute)]);
  assert.equal(calls,1);
  assert.equal((await submit()).credits,0.045);
  assert.equal(launched.length,1);
  assert.match((await status()).text,/FIFTEEN$/);
  for (const other of [{root:"other"},{thread:"other"}]) {
    for (const action of ["status","cancel"]) {
      const res=await status({...other,action,jobId:id});
      assert.equal(res.status,"failed");
      assert.doesNotMatch(res.text,/FIFTEEN/);
    }
  }
  assert.equal((await status({action:"cancel",jobId:id})).status,"succeeded");
});

test("cancel before claim stops execution, live cancel waits for confirmed stop", async t=>{
  fixture(t);
  let input,calls=0;
  const register=async (turn)=>dispatchCrew({...options,turn},async (_id,incoming)=>{input=incoming;});
  const first=await register("early");
  await status({action:"cancel",jobId:first.jobId});
  await runCrewJob(first.jobId,input,async ()=>{calls++;});
  assert.equal(calls,0);
  const {jobId}=await register("live");
  const worker=runCrewJob(jobId,input,(_row,_task,signal)=>new Promise(resolve=>{
    signal.addEventListener("abort",()=>resolve({status:"cancelled"}),{once:true});
  }));
  assert.equal((await status()).status,"running");
  assert.equal((await status({action:"cancel"})).status,"failed");
  assert.equal((await status({thread:"other",action:"cancel",jobId})).status,"failed");
  assert.equal((await status({action:"cancel",jobId})).status,"cancelling");
  await worker;
  assert.equal((await status({jobId})).status,"cancelled");
});

test("reject unsafe values, do not resubmit after failed launch or lost acknowledgement",async t=>{
  const dir=fixture(t);
  let count=0;
  const launch=async()=>{count++;};
  for (const bad of [{task:" "},{model:"--trust"},{timeout:0},{budget:Infinity},{budget:0},
    {budget:99},{task:"[headless run cli:fake]"},{task:"A".repeat(65537)},{hash:null},{thread:null}])
    assert.equal((await dispatchCrew({...options,...bad},launch)).status,"failed");
  assert.equal(count,0);
  assert.equal((await dispatchCrew({...options,turn:"fail"},async()=>{throw Error("secret");})).status,"failed");
  assert.doesNotMatch((await status()).text,/secret/);
  const first = await dispatchCrew(options,launch);
  const db=new DatabaseSync(join(dir,"crew-jobs.sqlite"));
  try {
    db.prepare("UPDATE crew_jobs SET updated=0,status='running' WHERE id=?").run(first.jobId);
    assert.doesNotMatch(JSON.stringify(db.prepare("SELECT * FROM crew_jobs").all()),/Review fixture|checkout-A|chat-A/);
  } finally { db.close(); }
  assert.equal((await dispatchCrew(options,launch)).status,"unknown");
  assert.equal(count,1);
  assert.equal((await status()).jobId,first.jobId);
});

test("require matched transcript, model, run ID, output, exit and absence of tools", t=>{
  const crew=fixture(t),work=join(crew,"empty"),slot="chat-2-1797533667";
  const dir=join(crew,"sessions"),transcript=join(dir,"dashboard_"+slot+".jsonl");
  mkdirSync(dir);
  const result={status:"done",exit_code:0, completed:true, started:true, asks:0,
    approval_mode:"none",mode:"chat",slot,agent:{name:"relay-review"},cwd:work,
    run_id:"f".repeat(16),credits:0.125,transcript,unclosed:[]};
  const head={_type:"metadata",closed:true,model,agent:result.agent.name,project:work};
  const user={role:"user",content:"[headless run cli:"+result.run_id+"]\n\nreview"};
  const answer={role:"assistant",content:"verified",meta:{turn_stats:{model}}};
  const check=(patch={},code=0)=>verifyCrew({...result,...patch},code,{crew,work},"review",{model,budget:1});
  function write(...rows) { writeFileSync(transcript,rows.map(x=>JSON.stringify(x)).join("\n")); }
  write(head,user,answer);
  assert.equal(check().answer,"verified");
  for (const bad of [{run_id:"0".repeat(16)},{slot:"../other"},{completed:false},{started:false},{exit_code:1},
    {approval_mode:"trust"},{transcript:join(crew,"foreign.jsonl")},{unclosed:["a"]},{agent:{name:"kirocrew"}}])
    assert.equal(check(bad).status,"unknown");
  assert.equal(check({credits:1.1}).status,"budget");
  assert.equal(check({status:"asked",exit_code:3},3).status,"approval");
  assert.equal(check({status:"timeout",exit_code:4},4).status,"timeout");
  assert.equal(check({status:"budget",exit_code:5},5).status,"budget");
  for (const records of [[head,user],[head,user,user,answer],[head,user,{...answer,content:""}],
      [head,user,{...answer,meta:{turn_stats:{model:"other"}}}],[{...head,project:"elsewhere"},user,answer]]) {
    write(...records);
    assert.equal(check().status,"unknown");
  }
  write(head,user,{role:"tool",content:"Not a reply"},answer);
  assert.equal(check().status,"approval");
  assert.ok(!check().answer);
});

test("a verified reply is durable before the gateway or temporary files are cleaned",async t=>{
  fixture(t);
  let input;
  const sent=await dispatchCrew(options,async (_id,arg)=>{ input=arg; });
  let beforeCleanup;
  await runCrewJob(sent.jobId,input,async (_row,_task,_signal,lifecycle)=>{
    lifecycle.publish({status:"succeeded",answer:"published before cleanup",credits:0.01});
    beforeCleanup=await status();
    throw Error("interruption after verification");
  });
  assert.equal(beforeCleanup.status,"succeeded");
  assert.match(beforeCleanup.text,/published before cleanup$/);
  assert.deepEqual(await status(),beforeCleanup);
});

test("lost process: recover only a matched, closed, tool-free reply without inferring CLI success",async t=>{
  const data=fixture(t), home=mkdtempSync(join(tmpdir(),"relay-crew-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  let launches=0;
  const {jobId}=await dispatchCrew(options,async ()=>{launches++;});
  const work=join(home,"work"),crew=join(home,"crew"),agent="relay-review",slot="chat-7-1234";
  const runId="a".repeat(16),prompt="Development review "+jobId+" (only analyze the text below).\n\n"+options.task;
  const agents=join(crew,"kiro","agents"),tokens=join(crew,"usage","tokens"),sessions=join(crew,"sessions");
  for (const dir of [work,agents,tokens,sessions]) mkdirSync(dir,{recursive:true});
  const write=(file,value)=>writeFileSync(file,JSON.stringify(value));
  writeFileSync(join(home,"prompt.txt"),prompt);
  write(join(agents,agent+".json"),{name:agent,model,tools:[],includeMcpJson:false,
    permissions:{rules:[{capability:"all",effect:"deny"}]}});
  write(join(crew,"config.json"),{agent:{acp_backend:"kas",approval_mode:"interactive"},hooks:{auto_deny_tools:["*"]}});
  const event={operation:"chat_headless_run",source:"dashboard",outcome:"allowed",resources:"slot="+slot+" run="+runId};
  write(join(crew,"security_events.jsonl"),event);
  const usage={agent,model,slot,harness:"kas",transcript:"dashboard:"+slot,provider:"acp",
    stop_reason:"end_turn",delivered:true,credits:0.03};
  const bill=join(tokens,"2026-01-01.jsonl");
  write(bill,usage);
  const head={_type:"metadata",closed:true,project:work,model,agent,agent_no_tools_notice:agent,execution_context:{selection_name:agent}};
  const user={role:"user",content:"[headless run cli:"+runId+"]\n\n"+prompt};
  const answer={role:"assistant",content:"synthetic result",meta:{turn_stats:{model}}};
  const transcript=join(sessions,"dashboard_"+slot+".jsonl");
  const save=rows=>writeFileSync(transcript,rows.map(r=>JSON.stringify(r)).join("\n"));
  save([head,user,answer]);
  const db=new DatabaseSync(join(data,"crew-jobs.sqlite"));
  const binding=crewCheckpoint(home,prompt);
  try {
    db.prepare("INSERT INTO crew_checkpoints VALUES (?,?,?,?)").run(jobId,binding.folder,binding.identity,binding.seed);
    db.prepare("UPDATE crew_jobs SET status='running',updated=? WHERE id=?").run(Date.now(),jobId);
    assert.equal((await status()).status,"running");
    db.prepare("UPDATE crew_jobs SET updated=0 WHERE id=?").run(jobId);
  } finally { db.close(); }
  assert.equal((await status({thread:"other",jobId})).status,"failed");
  for (const invalid of [[{...head,closed:false},user,answer],[{...head,model:"auto"},user,answer],
      [head,{...user,content:user.content+"forged"},answer],[head,user,{role:"tool"},answer]]) {
    save(invalid);
    const row=await status({jobId});
    assert.equal(row.status,"unknown");
    assert.doesNotMatch(row.text,/synthetic result/);
  }
  save([head,user,answer]);
  write(bill,{...usage,delivered:false});
  assert.doesNotMatch((await status()).text,/synthetic result/);
  write(bill,usage);
  const recovered=await status({jobId});
  assert.equal(recovered.status,"unknown");
  assert.equal(recovered.runId,runId);
  assert.equal(recovered.credits,usage.credits);
  assert.match(recovered.text,/仅找回原生回复，进程终态待核对。未自动重试。\n\nsynthetic result$/);
  save([head,user,{...answer,content:"changed"}]);
  assert.deepEqual(await status(),recovered);
  assert.deepEqual(await dispatchCrew(options,async()=>{launches++;}),recovered);
  assert.equal(launches,1);
});
