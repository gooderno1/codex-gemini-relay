import test from "node:test";
import assert from "node:assert/strict";
import { sha } from "../plugins/agy/lib/history.mjs";
import { askWithHistory } from "../plugins/agy/lib/replay.mjs";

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
