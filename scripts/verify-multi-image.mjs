// Live, subscription-only test of the relay media path with a deliberately
// small budget. The separate Codex host verification uses the normal budget.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openAgy, subscriptionOnly } from "../plugins/agy/lib/antigravity.mjs";
import { sha } from "../plugins/agy/lib/history.mjs";
import { createMediaPlan } from "../plugins/agy/lib/media-plan.mjs";
import { exec, executable } from "../plugins/agy/lib/process.mjs";
import { askWithHistory } from "../plugins/agy/lib/replay.mjs";
import { version } from "../plugins/agy/lib/version.mjs";

process.env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
await subscriptionOnly();
const root = path.resolve(import.meta.dirname, "..");
const base = path.join(root, "local_dev_work");
await mkdir(base,{recursive:true});
const folder = await mkdtemp(path.join(base, "multi-image-"));
const cwd = path.join(folder, "work");
await mkdir(cwd);
const cli = async args => (await exec(executable("agy"), args, {cwd, windowsHide:true, timeout:30000})).stdout.trim();
await cli(["login","--status"]);
assert.equal(JSON.parse(await cli(["usage","--json"])).status,"SUCCESS");

// All three public PNGs are transparent. Distinguish the foregrounds and
// lettering. No filenames or expected order are sent to the model.
const fixtures = [
  ["docs/brand/relay-light.png","wordmark"],
  ["docs/brand/relay-black.png","mono"],
  ["plugins/agy/assets/relay.png","color"],
];
if (randomInt(2)) [fixtures[0],fixtures[1]]=[fixtures[1],fixtures[0]];
if (randomInt(2)) fixtures.reverse();
const limitBytes = 900 * 1024;
const report = {version, cli:await cli(["--version"]), limitBytes, batches:[], mainImages:[0,0],
  expected:fixtures.map(([,label])=>label), tools:0, approvals:0, passed:false};
const snapshot = {turnIds:["first"],events:[],blocks:[],gaps:[]};
const content = [{type:"text",text:"请按原图顺序识别图标类别，读取图上的英文标题。"}];
for (const [file] of fixtures) {
  const data=await readFile(path.join(root,file));
  snapshot.blocks.push({type:"image",mimeType:"image/png",data:data.toString("base64")});
  content.push({type:"image",sha256:sha(data),mimeType:"image/png"});
}
snapshot.events.push({type:"userMessage",turn:"first",content});
const refs=content.slice(1).map(p=>p.sha256);
const db=new DatabaseSync(":memory:");
const connect=sessionId=>openAgy(cwd,{sessionId,relayOnly:true,plan:true,
  onTool(){ report.tools++; },permission(){ report.approvals++; return null; }});
const parse=text=>JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
const seen=[], sessions=new Set();
const description="一幅图归为一类。有英文文字的横版标识归为 wordmark，仅单色双环归为 mono，仅蓝绿双色双环归为 color。";
async function onBatch({blocks,index,total,refs:batch,bytes}) {
  const peer=await connect();
  try {
    assert.ok(peer.sessionId && !sessions.has(peer.sessionId));
    sessions.add(peer.sessionId);
    const actual=blocks.filter(b=>b.type==="image").map(b=>sha(Buffer.from(b.data,"base64")));
    assert.deepEqual(actual,batch);
    seen.push(...actual);
    assert.equal(total,2);
    assert.ok(bytes<=limitBytes*2/3);
    const text=await peer.ask([{type:"text",text:description+
      "只读取本批图片，不使用工具。逐图写明图片的原编号、类别、可见的英文文字和图形颜色。不得臆造缺失图片。"},...blocks],90000);
    report.batches.push({index, count:actual.length, bytes});
    console.log("Batch",index,"of",total,"images",actual.length);
    return text;
  } finally {await peer.close();}
}
async function ask(peer, round, question) {
  const mediaPlan=createMediaPlan(db,peer.sessionId,snapshot,{limitBytes});
  return askWithHistory({ask:blocks=>{
    report.mainImages[round]+=blocks.filter(b=>b.type==="image").length;
    return peer.ask(blocks,90000);
  }},question,snapshot,()=>true,{mediaPlan,onBatch});
}
let main;
try {
  main=await connect();
  const id=main.sessionId;
  assert.ok(id);
  sessions.add(id);
  const first=await ask(main,0,description+
    '仅根据分批核验结果回答，不调用工具、不再取图。只输出 JSON 对象，字段 labels 是按图片原编号 1 到 3 的三个类别字符串组成的数组，字段 title 是含文字的图片中完整英文标题。');
  const row=parse(first);
  assert.deepEqual(seen,refs);
  assert.equal(report.batches.length,2);
  assert.equal(sessions.size,3);
  report.classesMatched=JSON.stringify(row.labels)===JSON.stringify(report.expected);
  report.titleMatched=row.title==="Codex Gemini Relay";
  assert.ok(report.classesMatched && report.titleMatched,"Image classes or title did not match");
  await main.close();
  main=await connect(id);
  assert.equal(main.sessionId,id);
  const followup="根据上轮结果，含文字的是第几张图？仅返回对应的阿拉伯数字，不用工具、不再取图。";
  snapshot.events.push({turn:"first",type:"agentMessage",text:first},
    {turn:"next",type:"userMessage",content:[{type:"text",text:followup}]});
  snapshot.turnIds.push("next");
  const next=await ask(main,1,followup);
  report.followupMatched=next.trim()===String(report.expected.indexOf("wordmark")+1);
  assert.ok(report.followupMatched);
  assert.deepEqual(report.mainImages,[0,0]);
  assert.deepEqual(seen,refs);
  assert.equal(report.tools,0);
  assert.equal(report.approvals,0);
  assert.deepEqual(snapshot.gaps,[]);
  report.passed=true;
} finally {
  await main?.close();
  db.close();
  await writeFile(path.join(folder,"report.json"),JSON.stringify(report,null,2));
  console.log(path.basename(folder),report);
}
