import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir, mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {importFixture} from "./fixture-import.mjs";
import {sha, rootKey} from "../plugins/agy/lib/history.mjs";
import {registry, claim, saveReply} from "../plugins/agy/lib/registry.mjs";
import {admit, bindUser} from "../plugins/agy/lib/workflow.mjs";
import {lookupReceipt, receiptStats, describeFailure, effectOf} from "../plugins/agy/lib/receipt-info.mjs";
import {version} from "../plugins/agy/lib/version.mjs";

async function fixture(t) {
  const cwd=await mkdtemp(path.join(tmpdir(),"agy-receipt-"));
  const other=path.join(cwd,"another-project");
  await mkdir(other);
  const previous=process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA=path.join(cwd,"data");
  const db=registry(true),root=await rootKey(cwd),thread=randomUUID();
  const meta={threadId:thread}, info={id:thread,cwd};
  const turns=[], calls=[];
  const {lease}=claim(db,root,thread);
  const connect=async()=>({
    async request(method,params) {
      calls.push(method);
      assert.equal(params.threadId,thread);
      if (method==="thread/read") return {thread:info};
      assert.equal(method,"thread/turns/list");
      assert.equal(params.itemsView,"full");
      assert.equal(params.sortDirection,"desc");
      const offset=Number(params.cursor ?? 0);
      return {data:turns.slice(offset,offset+1),nextCursor:offset+1<turns.length ? String(offset+1) : null};
    },
    async close(){calls.push("close");},
  });
  t.after(async()=>{
    db.close();
    if (previous===undefined) delete process.env.CODEX_AGY_DATA;
    else process.env.CODEX_AGY_DATA=previous;
    await rm(cwd,{recursive:true,force:true});
  });
  const get=id=>lookupReceipt(cwd,meta,id,connect);
  function record() {
    const turn=randomUUID(),key=[root,thread,turn];
    const user={type:"userMessage",id:randomUUID(),content:[
      {type:"text",text:"SENSITIVE input"},
      {type:"image",url:"data:image/png;base64,QUJD"},
    ]};
    const hash=sha(JSON.stringify([user.id,user.content]));
    turns.unshift({id:turn,itemsView:"full",items:[user]});
    admit(db,key,user.content[0].text);
    bindUser(db,key,hash);
    const answer="SENSITIVE "+randomUUID()+"\n\n原文  \n";
    const id=saveReply(db,{root,thread,turn,hash,answer,lease,digest:"SENSITIVE",gaps:["AGY_EXACT_TEXT"]});
    return {id,key,hash,user,answer};
  }
  return {cwd,other,db,meta,info,turns,calls,connect,get,record};
}

test("receipt lookup follows visible turns and skips only known continuation prompts",async t=>{
  const {db,turns,calls,get,record}=await fixture(t);
  const first=record(),last=record();
  const continuation="synthetic continuation";
  db.prepare("UPDATE frontdesk_inputs SET continuations=? WHERE root=? AND thread=? AND turn=?")
    .run(JSON.stringify([sha(continuation)]),...last.key);
  turns[0].items.push({type:"userMessage",id:randomUUID(),content:[{type:"text",text:continuation}]});
  assert.equal(await get(),last.id);
  assert.equal((await get(first.id)).row.answer,first.answer);
  assert.equal((await get(last.id)).diagnostic,null);
  turns.shift(); // A host revert retains the same thread ID.
  assert.equal(await get(last.id),null);
  assert.equal(await get(),first.id);
  assert.equal(calls.filter(c=>c==="thread/read").length,calls.filter(c=>c==="close").length);
});

test("original text is unavailable after edits, image changes, a new input, or incomplete history",async t=>{
  const {db,get,record,turns}=await fixture(t);
  const {id,key,user}=record();
  for (const mutate of [
    msg=>{msg.id=randomUUID();},
    msg=>{msg.content[0].text+=" changed";},
    msg=>{msg.content[1].url="data:image/png;base64,REVG";},
  ]) {
    const changed=structuredClone(user);
    mutate(changed);
    turns[0].items=[changed];
    assert.equal(await get(),null);
    assert.equal(await get(id),null);
  }
  turns[0].items=[user,{type:"userMessage",id:randomUUID(),content:[{type:"text",text:"new request"}]}];
  assert.equal(await get(id),null);
  turns[0].items=[user];
  turns[0].itemsView="summary";
  assert.equal(await get(id),null);
  turns[0].itemsView="full";
  assert.equal(await get(),id);
  bindUser(db,key,sha("replaced"));
  assert.equal(await get(id),null);
});

test("a receipt token cannot override the host's current project and chat",async t=>{
  const {cwd,other,info,meta,calls,get,record,connect}=await fixture(t);
  const {id}=record();
  assert.equal(await lookupReceipt(cwd,{},id,connect),null);
  assert.equal(await lookupReceipt(cwd,{threadId:randomUUID()},id,connect),null);
  assert.equal(await lookupReceipt(other,meta,id,connect),null);
  assert.equal(await get("not-a-receipt"),null);
  assert.deepEqual(calls,[]);
  info.id=randomUUID();
  assert.equal(await get(id),null);
  info.id=meta.threadId;
  info.cwd=other;
  assert.equal(await get(),null);
  assert.equal(calls.includes("thread/turns/list"),false);
});

test("cached submission and review preserve the original answer and count reads without asking agy",async t=>{
  const {cwd,db,get,meta,record,connect}=await fixture(t);
  const {key,hash,id,answer}=record();
  const stats=receiptStats(db,key,hash);
  Object.assign(stats.data,{version:"0.8.5",stage:"review",reason:"recovered",effects:"written",
    requests:4,repairs:1,recoveries:1,batches:2,waits:3});
  stats.save();
  globalThis.receiptHost=connect;
  t.after(()=>{delete globalThis.receiptHost;});
  const {submit}=await importFixture(new URL("../plugins/agy/lib/submit.mjs?receipt-test",import.meta.url),{
    "./process.mjs":"export const openCodex=globalThis.receiptHost",
    "./antigravity.mjs":"export function openAgy(){throw Error('unexpected model connection')}",
  });
  const call={...meta,turnId:key[2]};
  for (const review of [null,{workId:randomUUID(),outcome:"completed",report:"SENSITIVE report"}]) {
    const response=await submit(cwd,call,false,review);
    assert.equal(response.receipt,id);
    assert.equal(response.text,answer);
    assert.deepEqual(response.gaps,[]);
  }
  assert.equal(await get(),id);
  const {diagnostic}=await get(id);
  assert.deepEqual(diagnostic,{version:"0.8.5",readerVersion:version,stage:"验收",reason:"媒体超限已恢复",
    effects:"写入工具报告完成",requests:4,repairs:1,recoveries:1,batches:2,cacheReads:2,waits:3});
  assert.deepEqual((await get(id)).diagnostic,diagnostic);
  assert.equal(receiptStats(db,key,sha("another input")).data.cacheReads,0);
});

test("diagnostics ignore foreign metadata, private error text and invalid counters",async t=>{
  const {db,get,record}=await fixture(t);
  const {key,hash,id}=record();
  const stats=receiptStats(db,key,hash);
  Object.assign(stats.data,{version:"SENSITIVE",stage:"constructor",reason:"SENSITIVE",effects:"__proto__",
    extra:"SENSITIVE",requests:-1,repairs:"SENSITIVE",recoveries:1.5,batches:2**55,waits:null});
  stats.save();
  const {diagnostic}=await get(id);
  assert.deepEqual(diagnostic,{version:null,readerVersion:version,stage:"未知",reason:"未知",effects:"未知",
    requests:0,repairs:0,recoveries:0,batches:0,cacheReads:0,waits:0});
  assert.equal(describeFailure(new Error("SENSITIVE private message")),"service");
  assert.equal(describeFailure({code:"AGY_MEDIA_LIMIT"}),"media");
  db.prepare("UPDATE receipt_stats SET stats=? WHERE root=? AND thread=? AND turn=? AND prompt_hash=?")
    .run('{"invalid":',...key,hash);
  const damaged=await get(id);
  assert.equal(damaged.row.id,id);
  assert.equal(damaged.diagnostic,null);
  assert.equal(receiptStats(db,key,hash).data.cacheReads,0);
});

test("recorded activity and confirmed write results have different diagnostic labels",()=>{
  const native=event=>[{events:JSON.stringify([event])}];
  assert.equal(effectOf([],[]),"none");
  assert.equal(effectOf([],native({kind:"read",status:"completed"})),"read");
  assert.equal(effectOf([],native({kind:"edit",status:"inProgress"})),"possible");
  assert.equal(effectOf([{type:"commandExecution",status:"completed"}],[]),"possible");
  assert.equal(effectOf([],native({operation:"write",status:"ok"})),"written");
  assert.equal(effectOf([{type:"fileChange",status:"completed"}],[]),"written");
});

test("the receipt viewer separates routing problems from malformed replies",async t=>{
  const {db,get,record}=await fixture(t);
  const {key,hash,id}=record();
  const stats=receiptStats(db,key,hash);
  for (const [reason,expected] of [["assignment",/指派/],["mode",/模式/],["handoff",/Codex/],["protocol",/格式/]]) {
    Object.assign(stats.data,{stage:"assignment",reason});
    stats.save();
    const {diagnostic}=await get(id);
    assert.equal(diagnostic.stage,"指派核对");
    assert.match(diagnostic.reason,expected);
  }
});
