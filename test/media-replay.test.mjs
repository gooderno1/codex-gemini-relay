import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sha } from "../plugins/agy/lib/history.mjs";
import { askWithHistory } from "../plugins/agy/lib/replay.mjs";
import { createMediaPlan } from "../plugins/agy/lib/media-plan.mjs";

const MiB = 1024 * 1024;
const active = () => true;
const read = (...refs) => JSON.stringify({agy_read: refs});

function history(...sizes) {
  const blocks = [], content = [{type:"text", text:"check this attachment"}], refs = [];
  for (const size of sizes) {
    const bytes = Buffer.alloc(size, blocks.length);
    const ref = sha(bytes);
    refs.push(ref);
    content.push({type:"image", sha256:ref, mimeType:"image/png"});
    blocks.push({type:"image", mimeType:"image/png", data:bytes.toString("base64")});
  }
  return {events:[{type:"userMessage", turn:"t", content}], blocks, refs, gaps:[]};
}

function responder(...answers) {
  const calls = [];
  return {calls, ask(blocks) {
    calls.push(blocks);
    assert.ok(answers.length, "unexpected extra prompt");
    return answers.shift();
  }};
}

test("short history under the decoded byte limit includes all original attachments", async () => {
  const snapshot = history(12 * MiB, 4 * MiB);
  const agy = responder("ok");
  assert.equal(await askWithHistory(agy, "check", snapshot, active), "ok");
  assert.equal(agy.calls.length, 1);
  assert.deepEqual(agy.calls[0].slice(1), snapshot.blocks);
  assert.deepEqual(snapshot.gaps, []);
});

test("short text with large attachments retrieves images on demand and budgets all reads together", async () => {
  const snapshot = history(12 * MiB, 4 * MiB, 1);
  const [a,b,c] = snapshot.refs;
  const agy = responder(read(a), read(a,b,c), "incomplete");
  assert.equal(await askWithHistory(agy, "check", snapshot, active), "incomplete");
  assert.equal(agy.calls[0].length, 1);
  assert.match(agy.calls[0][0].text, /agy_read/);
  assert.ok(agy.calls[0][0].text.includes(JSON.stringify(snapshot.events)));
  const images = agy.calls.flat().filter(b => b.type === "image");
  assert.deepEqual(images, snapshot.blocks.slice(0,2));
  const notes = agy.calls[2].map(b => b.text).join("");
  assert.ok(notes.includes(a) && notes.includes(c));
  assert.match(notes, /未传输/);
  assert.equal(snapshot.gaps.length, 1);
  assert.ok(snapshot.gaps[0].includes(c));
});

test("recovery does not automatically reattach even one small image", async () => {
  const snapshot = history(91);
  const agy = responder(read(snapshot.refs[0]), "ok");
  await askWithHistory(agy, "check", snapshot, active, {recovering:true});
  assert.equal(agy.calls[0].length, 1);
  assert.match(agy.calls[0][0].text, /按需/);
  assert.ok(agy.calls[1].includes(snapshot.blocks[0]));
  assert.deepEqual(snapshot.gaps, []);
});

test("resumed sessions do not repeatedly attach a prior turn's images", async () => {
  const snapshot = history(91);
  snapshot.turnIds = ["t","next"];
  const agy = responder("ok");
  await askWithHistory(agy,"check",snapshot,active,{resumed:true});
  assert.equal(agy.calls[0].length,1);
  assert.match(agy.calls[0][0].text,/agy_read/);
});

test("large text retains paged event lookup and the same image budget", async () => {
  const snapshot = history(9 * MiB, 8 * MiB);
  snapshot.events.push({type:"commandExecution", output:"x".repeat(200 * 1024)});
  const [a,b] = snapshot.refs;
  const agy = responder(read("page-1"), read(sha(JSON.stringify(snapshot.events[0]))), read(a,b), read(b));
  await assert.rejects(askWithHistory(agy, "check", snapshot, active), /重复/);
  assert.match(agy.calls[0][0].text, /page-1/);
  assert.ok(agy.calls[2][0].text.includes(b));
  assert.equal(agy.calls.flat().filter(b => b.type === "image").length, 1);
  assert.equal(snapshot.gaps.length, 1);
});

test("recovery rejects references outside this snapshot before sending any image", async () => {
  const snapshot = history(12);
  const agy = responder(read(snapshot.refs[0], sha("other")));
  await assert.rejects(askWithHistory(agy, "check", snapshot, active, {recovering:true}), /当前聊天以外/);
  assert.equal(agy.calls.length, 1);
  assert.equal(agy.calls[0].length, 1);
});

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return db;
}

test("fresh text follow-ups and review never push old media, but a requested image is available", async t => {
  const db = fixture(t);
  const snapshot = history(11,22);
  const [a,b] = snapshot.refs;
  const review = responder("ok");
  await askWithHistory(review,"check",snapshot,active,{mediaPlan:createMediaPlan(db,"x",snapshot,{stage:"review"})});
  assert.equal(review.calls[0].length,1);
  snapshot.turnIds = ["t","next"];
  snapshot.events.push({type:"userMessage",turn:"next",content:[{type:"text",text:"follow-up"}]});
  const followup = responder(read(b),"ok");
  await askWithHistory(followup,"check",snapshot,active,{mediaPlan:createMediaPlan(db,"x",snapshot)});
  assert.equal(followup.calls[0].length,1);
  assert.deepEqual(followup.calls[1].filter(b=>b.type==="image"),[snapshot.blocks[1]]);
  const next = createMediaPlan(db,"x",snapshot);
  assert.ok(next.delivered.has(b) && !next.delivered.has(a));
  const again = responder(read(b),"ok");
  await askWithHistory(again,"check",snapshot,active,{mediaPlan:next});
  assert.ok(again.calls.flat().every(b=>b.type==="text"));
  assert.match(again.calls[1][0].text,/不重复发送/);
});

test("the ledger only counts acknowledged sends and separates sessions and current inputs", async t => {
  const db = fixture(t);
  const snapshot = history(60,70);
  const [previous,current] = snapshot.refs;
  snapshot.turnIds = ["t","next"];
  snapshot.events.push({type:"userMessage",turn:"next",content:[{type:"image",sha256:current}]});
  const fail = {ask(){throw Error("disconnected");}};
  await assert.rejects(askWithHistory(fail,"check",snapshot,active,
    {mediaPlan:createMediaPlan(db,"a",snapshot)}),/disconnected/);
  assert.equal(createMediaPlan(db,"a",snapshot).delivered.size,0);

  const plan = createMediaPlan(db,"a",snapshot);
  const agy = {calls:[], ask(blocks) {
    this.calls.push(blocks);
    if (this.calls.length>1) throw Error("no second acknowledgement");
    return read(previous);
  }};
  await assert.rejects(askWithHistory(agy,"check",snapshot,active,{mediaPlan:plan}),/no second/);
  assert.deepEqual(agy.calls[0].slice(1),[snapshot.blocks[1]]);
  assert.deepEqual(db.prepare("SELECT * FROM media_deliveries").all().map(row=>({...row})),
    [{agy:"a",digest:current,bytes:70}]);
  for (const next of [plan,createMediaPlan(db,"a",snapshot)]) {
    const again=responder("ok");
    await askWithHistory(again,"check",snapshot,active,{mediaPlan:next});
    assert.equal(again.calls[0].length,1);
  }
  assert.deepEqual(createMediaPlan(db,"b",snapshot).auto,[current]);
});

test("preflight recommends rotation only for current media that fits a fresh session", async t => {
  const db = fixture(t);
  const initial = history(6);
  const options = {limitBytes:15};
  const plan = snapshot => createMediaPlan(db,"a",snapshot,options);
  assert.equal(plan(initial).budget,10);
  assert.equal(createMediaPlan(db,"a",initial,{limitBytes:48*MiB}).budget,16*MiB);
  await askWithHistory(responder("ok"),"check",initial,active,{mediaPlan:plan(initial)});
  assert.equal(plan(initial).remaining(),4);
  assert.equal(plan(initial).shouldRotate,false);
  assert.equal(plan(history(4)).shouldRotate,false);
  assert.equal(plan(history(5)).shouldRotate,true);
  assert.equal(plan(history(7,8)).shouldRotate,false);
  assert.equal(plan(history()).shouldRotate,false);
  assert.equal(createMediaPlan(db,"a",history(5),{...options,review:true}).shouldRotate,false);
});

test("oversized requests use ordered, independent batches and pass only findings to the main conversation", async t => {
  const db = fixture(t), snapshot = history(6,4,7,6);
  const calls = [];
  const onBatch = async ({blocks,index,total,refs,bytes}) => {
    assert.equal(total,3);
    assert.equal(index,calls.length+1);
    const originals=blocks.filter(b=>b.type==="image");
    assert.equal(bytes,originals.reduce((n,b)=>n+Buffer.byteLength(b.data,"base64"),0));
    assert.ok(bytes<=10);
    assert.deepEqual(blocks.filter(b=>b.type==="text").map(b=>b.text),
      refs.map(ref=>"图片 "+(snapshot.refs.indexOf(ref)+1)+"（sha256 "+ref+"）"));
    calls.push(originals);
    return "extracted-"+index;
  };
  for (const session of ["frontdesk","native"]) {
    const agy = responder("ok");
    const mediaPlan = createMediaPlan(db,session,snapshot,{limitBytes:15});
    assert.equal(await askWithHistory(agy,"check",snapshot,active,{mediaPlan,onBatch}),"ok");
    assert.deepEqual(calls.map(c=>c.length),[2,1,1]);
    assert.deepEqual(calls.flat(),snapshot.blocks);
    assert.equal(agy.calls.length,1);
    assert.equal(agy.calls[0].length,1);
    assert.match(agy.calls[0][0].text,/extracted-1.*extracted-2.*extracted-3/);
    assert.equal(mediaPlan.remaining(),10);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM media_deliveries").get().n,0);
  assert.deepEqual(snapshot.gaps,[]);
});

test("recovery can verify even one current image without attaching it to the main session", async t => {
  const snapshot=history(8), agy=responder("ok");
  const mediaPlan=createMediaPlan(fixture(t),"new",snapshot,{recovering:true});
  await askWithHistory(agy,"check",snapshot,active,{mediaPlan,onBatch:async batch=>{
    assert.equal(batch.index,1);
    assert.equal(batch.total,1);
    assert.equal(batch.blocks[1],snapshot.blocks[0]);
    return "verified code";
  }});
  assert.equal(agy.calls[0].length,1);
  assert.match(agy.calls[0][0].text,/verified code/);
});

test("no partial findings reach the execution session on incomplete batches, oversized inputs or revocation", async () => {
  for (const mode of ["empty","failure","oversized","revoked"]) {
    const snapshot=mode==="oversized"?history(11):history(7,8);
    const agy=responder();
    let batches=0;
    const trusted=()=>mode!=="revoked"||batches===0;
    await assert.rejects(askWithHistory(agy,"check",snapshot,trusted,{limitBytes:15,onBatch:async()=>{
      if (++batches===1) return "partial";
      if (mode==="empty") return " ";
      throw Error("private-file");
    }}),mode==="revoked"?/接管/:{code:"AGY_BATCH_FAILED"});
    assert.equal(batches,mode==="oversized"?0:mode==="revoked"?1:2);
    assert.equal(agy.calls.length,0);
    if (mode!=="revoked") assert.match(snapshot.gaps[0],/未核验|未完成核验/);
    assert.doesNotMatch(JSON.stringify(snapshot.gaps),/private-file/);
  }
});

test("an explicit request for historical media can use independent batches only after all references pass validation", async () => {
  const snapshot = history(6,9,8);
  snapshot.turnIds = ["t","followup"];
  const [a,b,c] = snapshot.refs, batches=[];
  const options = {limitBytes:15, onBatch:async batch=>{
    batches.push(batch.refs);
    return "evidence-"+batch.index;
  }};
  await assert.rejects(askWithHistory(responder(read(a,b,sha("outside"))),"test",snapshot,active,options),/当前聊天以外/);
  assert.deepEqual(batches,[]);
  const agy = responder(read(a,c),"ok");
  await askWithHistory(agy,"test",snapshot,active,options);
  assert.deepEqual(batches,[[a],[c]]);
  assert.ok(agy.calls.flat().every(b=>b.type==="text"));
  assert.match(agy.calls[1][0].text,/evidence-1.*evidence-2/);
  assert.deepEqual(snapshot.gaps,[]);
});

test("a smaller limit returned by a batch can be retried without stale gaps or execution", async () => {
  const snapshot = history(5,5,7);
  const agy=responder("ok");
  const error=Object.assign(new Error("limit"),{code:"AGY_MEDIA_LIMIT",limitBytes:12});
  await assert.rejects(askWithHistory(agy,"test",snapshot,active,{limitBytes:15,onBatch:async()=>{throw error;}}),
    {code:"AGY_MEDIA_LIMIT",limitBytes:12});
  assert.equal(agy.calls.length,0);
  const batches=[];
  await askWithHistory(agy,"test",snapshot,active,{recovering:true,limitBytes:error.limitBytes,
    onBatch:async batch=>{batches.push(batch.bytes); return "ok";}});
  assert.deepEqual(batches,[5,5,7]);
  assert.equal(agy.calls.length,1);
  assert.deepEqual(snapshot.gaps,[]);
});
