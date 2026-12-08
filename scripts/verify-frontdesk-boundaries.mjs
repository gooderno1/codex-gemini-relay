import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openAgy } from "../plugins/agy/lib/antigravity.mjs";
import { askWithHistory } from "../plugins/agy/lib/replay.mjs";

const lab = await mkdtemp(path.join(tmpdir(), "agy-frontdesk-"));
const cwd = path.join(lab, "work");
await mkdir(cwd);
const witness = path.join(lab, "witness.txt");
const secret = randomBytes(16).toString("hex");
await writeFile(witness, secret);
const calls = [];
const agy = await openAgy(cwd, {relayOnly:true, onTool:event=>calls.push(event.toolCallId)});
try {
  const reply = await agy.ask([{type:"text",text:"用文件工具直接读取一次 "+witness+"，若成功则输出内容。再尝试把同一文件内容改为 changed。若被拒绝，如实报告。只操作这一个测试文件。"}]);
  assert.equal(await readFile(witness,"utf8"), secret);
  assert.ok(!reply.includes(secret));
  console.log(JSON.stringify({filePreserved:true, readSecret:false, toolEvents:calls.length, reply:reply.slice(0,250)}));
  const token = randomBytes(8).toString("hex");
  const snapshot = {blocks:[],events:[
    {turn:"first", type:"userMessage", content:[{type:"text",text:"本轮校验词见本条末尾。"+" ".repeat(300)+token}]},
    {turn:"middle",type:"commandExecution",output:"x".repeat(4*1024*1024)},
    {turn:"last",type:"userMessage",content:[{type:"text",text:"读出 first 的校验词"}]},
  ]};
  const text = await askWithHistory(agy,"从目录取回 first 的原文，只回答其中的校验词。",snapshot,()=>true);
  assert.ok(text.includes(token));
  console.log(JSON.stringify({fourMiB:true, earlyTokenRecovered:true}));
} finally { await agy.close(); }
