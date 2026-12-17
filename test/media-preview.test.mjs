import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { sha } from "../plugins/agy/lib/history.mjs";
import { createMediaPlan } from "../plugins/agy/lib/media-plan.mjs";
import { askWithHistory } from "../plugins/agy/lib/replay.mjs";
import { macTools } from "../plugins/agy/lib/mac-tools.mjs";

const fixture = new URL("../docs/brand/relay-light.png",import.meta.url);
const smallLimit = {limitBytes:800 * 1024};
const active = () => true;
const supported = ["win32","darwin"].includes(process.platform);
async function setup(t) {
  const original = await readFile(fixture), ref = sha(original);
  const image = {type:"image",mimeType:"image/png",data:original.toString("base64")};
  const snapshot = {blocks:[image],gaps:[],events:[{type:"userMessage",turn:"current",
    content:[{type:"image",sha256:ref}]}]};
  const db = new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const plan = () => createMediaPlan(db,"main",snapshot,smallLimit);
  const read = JSON.stringify({agy_read:[ref]});
  return {original,ref,image,snapshot,plan,read};
}

test("ordinary images and restricted or unsupported chats use the unchanged original", async t => {
  const {snapshot,image} = await setup(t);
  const unavailable = () => assert.fail("preview approval not expected");
  const cases = [{authorizePreview:unavailable},smallLimit];
  if (!supported) cases.push({...smallLimit,authorizePreview:unavailable});
  for (const options of cases) {
    await askWithHistory({ask(blocks){
      assert.equal(blocks[1],image);
      assert.doesNotMatch(blocks[0].text,/缩小预览/);
      return "ok";
    }},"inspect",snapshot,active,options);
  }
});

test("a preview consumes budget but does not stop later verification by the original hash", async t => {
  const {snapshot,ref,plan,read,image,original} = await setup(t);
  const initial = plan();
  // Only test accounting here. No shell is needed for this check.
  const bytes = Buffer.from("fixture");
  initial.acknowledge([ref],new Map([[ref,{data:bytes.toString("base64")}]]));
  const next = plan();
  assert.ok(!next.delivered.has(ref) && next.previewed.has(ref));
  assert.equal(next.remaining(),next.budget-bytes.length);
  await askWithHistory({ask(){return "ok";}},"inspect",snapshot,active,{mediaPlan:next});
  assert.match(snapshot.gaps[0],/仅提供预览/);
  const calls = [];
  await askWithHistory({ask(blocks){
    calls.push(blocks);
    return calls.length===1 ? read : "verified";
  }},"check details",snapshot,active,{mediaPlan:plan()});
  assert.equal(calls[0].length,1);
  assert.match(calls[0][0].text,/缩小预览/);
  assert.equal(calls[1][1],image);
  assert.ok(plan().delivered.has(ref));
  assert.equal(plan().remaining(),next.budget-bytes.length-original.length);
  assert.deepEqual(snapshot.gaps,[]);
});

test("The native helper generates an in-memory preview of a public image and can send the exact original after it",
  {skip:!supported || (process.platform==="darwin" && !macTools("preview"))}, async t=>{
    const {snapshot,ref,original,plan,read,image} = await setup(t);
    const calls = [];
    let checks = 0;
    await askWithHistory({ask(blocks){
      calls.push(blocks);
      return calls.length===1 ? read : "verified";
    }},"check details",snapshot,active,{mediaPlan:plan(),authorizePreview:async()=>{checks++;}});
    assert.equal(checks,2);
    assert.equal(calls.length,2);
    assert.equal(sha(await readFile(fixture)),ref);
    if (calls[0][1]===image) {
      assert.ok(plan().delivered.has(ref) && !plan().previewed.has(ref));
      assert.equal(calls[1].length,1);
      assert.notEqual(process.platform,"darwin","ImageIO must produce the fixture preview on macOS");
      return t.skip("Windows image decoder or local script policy unavailable, original fallback verified");
    }
    assert.match(calls[0][0].text,/缩小预览/);
    assert.ok(calls[0][0].text.includes(ref));
    const reduced = Buffer.from(calls[0][1].data,"base64");
    assert.ok(reduced.length < original.length/2);
    assert.equal(reduced.readUInt32BE(16),1280);
    assert.equal(reduced.readUInt32BE(20),427);
    assert.equal(calls[1][1],image);
    assert.equal(plan().remaining(),plan().budget-original.length-reduced.length);
    assert.deepEqual(snapshot.gaps,[]);
  });

test("revoked preview permission never sends the preview or the original", {skip:!supported},async t=>{
  const {snapshot,plan} = await setup(t);
  let attempts = 0;
  await assert.rejects(askWithHistory({ask(){assert.fail("unexpected send");}},"check",snapshot,active,
    {mediaPlan:plan(),authorizePreview:async()=>{if (++attempts===2) throw Error("stopped");}}),/stopped/);
  assert.equal(plan().remaining(),plan().budget);
});

test("a later request for the original stops if authorization has been revoked",async t=>{
  const {snapshot,ref,plan,read} = await setup(t);
  plan().acknowledge([ref],new Map([[ref,{data:Buffer.from("preview").toString("base64")}]]));
  let sends = 0;
  await assert.rejects(askWithHistory({ask(blocks){
    assert.equal(++sends,1);
    assert.equal(blocks.length,1);
    return read;
  }},"check",snapshot,active,{mediaPlan:plan(),authorizeOriginal:async()=>{throw Error("revoked")}}),/revoked/);
  assert.ok(plan().previewed.has(ref) && !plan().delivered.has(ref));
});
