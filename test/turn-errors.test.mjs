import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkAgyResponse, mediaFailure, recoveryReason, detachSession, failureText } from "../plugins/agy/lib/turn-errors.mjs";
import { registry, claim, bindFrontdeskSession, saveReply } from "../plugins/agy/lib/registry.mjs";
import { admit, bindUser } from "../plugins/agy/lib/workflow.mjs";
import { askDecision } from "../plugins/agy/lib/decision.mjs";

const warning = "\n⚠ agent executor error: generating and executing: resolving message[17] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824\n";
const malformed = "agy 未返回可识别的答复或交办，本轮未执行新工作。";

test("a terminal ACP warning takes precedence over partial output and never requests reformatting",async()=>{
  let retries=0;
  await assert.rejects(askDecision(async()=>{
    checkAgyResponse("partial output"+warning);
  },async()=>{retries++;},"check"),{code:"AGY_MEDIA_LIMIT"});
  assert.equal(retries,0);
  const failure=mediaFailure(warning);
  assert.match(failureText(failure,true),/24 MiB.*工具记录/);
  assert.match(failureText(failure,false),/未取得完整结果/);
  assert.match(mediaFailure(warning.replace("25165824","10485760")).message,/10 MiB/);
  assert.doesNotThrow(()=>checkAgyResponse(JSON.stringify({kind:"message",text:warning})));
  assert.doesNotThrow(()=>checkAgyResponse("Here is the error:"+warning+"It means the request failed."));
  assert.throws(()=>checkAgyResponse("\n⚠ agent executor error: unrelated failure\n"),{code:"AGY_EXECUTOR_ERROR"});
  assert.doesNotMatch(failureText(new Error(malformed),true),/未执行新工作/);
  assert.doesNotMatch(failureText(Object.assign(new Error("private command"),{code:-32000})),/private command/);
});

async function fixture(t) {
  const cwd=await mkdtemp(path.join(tmpdir(),"agy-failure-"));
  const backup=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=cwd;
  const db=registry(true);
  t.after(async()=>{
    db.close();
    if (backup===undefined) delete process.env.CODEX_AGY_DATA;
    else process.env.CODEX_AGY_DATA=backup;
    await rm(cwd,{recursive:true,force:true});
  });
  const thread=randomUUID();
  function start() {
    const key=[cwd,thread,randomUUID()];
    admit(db,key);
    bindUser(db,key,"input");
    return key;
  }
  return {db,thread,cwd,start};
}

test("only consecutive legacy protocol failures in the same chat trigger upgrade recovery",async t=>{
  const {db,thread,cwd,start}=await fixture(t);
  const fail=(key,message=malformed)=>db.prepare("UPDATE frontdesk_flow SET phase='failed',error=? WHERE root=? AND thread=? AND turn=?")
    .run("本轮 agy 接待未完成。"+message,...key);
  fail(start());
  assert.equal(recoveryReason(db,start()),"");
  fail(start(),"执行被拒绝");
  fail(start());
  assert.equal(recoveryReason(db,start()),"");
  fail(start());
  const current=start();
  assert.match(recoveryReason(db,current),/旧版/);
  assert.equal(recoveryReason(db,[cwd,randomUUID(),current[2]]),"");
  assert.equal(recoveryReason(db,[cwd+"-other",thread,current[2]]),"");
});

test("recovery is lease and input scoped and never resurrects an unbound broken session",async t=>{
  const {db,thread,cwd,start}=await fixture(t);
  const key=start(), old=claim(db,cwd,thread);
  bindFrontdeskSession(db,cwd,thread,old.lease,"broken",true);
  assert.throws(()=>detachSession(db,key,"input","stale"));
  assert.throws(()=>detachSession(db,key,"other",old.lease));
  assert.equal(old.id,undefined);
  assert.equal(db.prepare("SELECT agy FROM sessions").get().agy,"broken");
  detachSession(db,key,"input",old.lease);
  saveReply(db,{root:cwd,thread,turn:key[2],hash:"input",lease:old.lease,answer:"stopped",digest:"x",gaps:["AGY_MEDIA_LIMIT"]});
  db.exec("UPDATE sessions SET lease=NULL,until_ms=0");
  start(); // an interrupted turn with no receipt
  const next=start();
  assert.match(recoveryReason(db,next),/媒体上限/);
  const failed=claim(db,cwd,thread);
  assert.equal(failed.id,undefined);
  saveReply(db,{root:cwd,thread,turn:next[2],hash:"input",lease:failed.lease,answer:"startup failed",digest:"x",gaps:["AGY_TURN_FAILED"]});
  db.exec("UPDATE sessions SET lease=NULL,until_ms=0");
  assert.equal(claim(db,cwd,thread).id,undefined);
});
