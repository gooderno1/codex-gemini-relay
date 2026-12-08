import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { frontdeskMode, registry } from "../plugins/agy/lib/registry.mjs";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { openAgy } from "../plugins/agy/lib/antigravity.mjs";
import { hasRoutingHooks, setupHint } from "../plugins/agy/lib/routing.mjs";

// Every run creates a new synthetic chat. Only its test markers reach agy.
const nonce = randomBytes(6).toString("hex");
const standalone = process.argv.includes("--standalone");
const root = await mkdtemp(standalone ? path.join(tmpdir(), "agy-standalone-") : path.resolve("local_dev_work/composer-"));
if (!standalone) await copyFile("AGENTS.md", path.join(root, "AGENTS.md"));
const tag = "composer " + nonce;
const chat = await codexPrimary(root, {tag, readOnly:true, useProjectInstructions:true, turnTimeoutMs:200000,
  confirmTool(method, params) {
    const own = method === "mcpServer/elicitation/request" && params.serverName === "agy-local" &&
      ["agy_open","agy_submit","agy_status"].includes(params._meta?.tool_name) &&
      !Object.keys(params._meta?.tool_params ?? {}).length && !params.requestedSchema?.required?.length;
    return own ? {action:"accept",content:{}} : {action:"decline",content:null};
  }});
const db = registry(true);
const receipts = () => db.prepare("SELECT turn,answer FROM receipts WHERE thread=? ORDER BY rowid").all(chat.threadId);
try {
  const hooks = await chat.rpc.request("hooks/list",{threadId:chat.threadId});
  if (!hasRoutingHooks(hooks.data)) throw new Error(setupHint);
  const key = await rootKey(root);
  const legacy = await openAgy(root);
  const legacyId = legacy.sessionId;
  await legacy.close();
  db.prepare("INSERT INTO sessions(root,thread,agy) VALUES(?,?,?)").run(key,chat.threadId,legacyId);
  const enabled = () => frontdeskMode(db, key, chat.threadId).active;
  assert.equal(enabled(), false);
  const opened = await chat.ask([textInput("/agy")]);
  assert.ok(opened.items.some(item => item.type === "mcpToolCall" && item.tool === "agy_open"));
  assert.equal(enabled(), true);
  assert.equal(receipts().length, 0);
  const first = await chat.ask([textInput("请只回复 FIRST-" + nonce)]);
  assert.ok(first.text.includes("FIRST-" + nonce), first.text.slice(0,350));
  assert.equal(receipts().at(-1)?.answer, first.text);
  assert.deepEqual(first.items.filter(i => i.type === "agentMessage").map(i => i.text), [first.text]);
  const currentSession = () => db.prepare("SELECT agy FROM sessions WHERE root=? AND thread=?").get(key,chat.threadId).agy;
  const restricted = currentSession();
  assert.ok(restricted && restricted !== legacyId, "legacy sessions must migrate before receiving a task");
  console.log("bare-command-and-first-relay-confirmed");
  const activeExit = process.argv.includes("--queue-exit");
  const secondReply = chat.ask([textInput("请只回复 SECOND-" + nonce)]);
  if (activeExit) {
    const admittedNow = db.prepare("SELECT lease FROM sessions WHERE root=? AND thread=?");
    let secondEnded = false;
    secondReply.then(() => { secondEnded = true; }, () => { secondEnded = true; });
    for (let i = 0; i < 900 && !secondEnded && !admittedNow.get(key,chat.threadId)?.lease; i++) await delay(100);
    if (secondEnded) await secondReply;
    assert.ok(admittedNow.get(key,chat.threadId)?.lease, "agy must be processing before submitting exit");
    const result = await chat.rpc.request("thread/queue/add", {threadId:chat.threadId,
      clientUserMessageId:randomUUID(), input:[textInput("/agyoff")]});
    assert.ok(result.queuedSubmission?.id);
    assert.equal(receipts().length, 1, "exit should arrive before the agy reply");
    assert.ok(enabled());
    console.log("host-queued-exit-while-agy-active");
  }
  const second = await secondReply;
  assert.ok(second.text.includes("SECOND-" + nonce));
  assert.equal(receipts().at(-1)?.answer, second.text);
  assert.deepEqual(second.items.filter(i => i.type === "agentMessage").map(i => i.text), [second.text]);
  assert.equal(currentSession(), restricted, "the follow-up should resume the restricted main session");
  if (activeExit) {
    for (let i = 0; i < 900 && enabled(); i++) await delay(100);
    assert.equal(enabled(),false,"host should apply the queued exit after the accepted reply");
    let exitCompleted = false;
    for (let i = 0; i < 180; i++) {
      const latest = await chat.rpc.request("thread/turns/list",{threadId:chat.threadId,limit:1,sortDirection:"desc",itemsView:"full"});
      const turn = latest.data[0];
      if (turn?.status === "completed" && turn.items.some(item => item.type === "userMessage" &&
        item.content.some(part => part.type === "text" && part.text === "/agyoff"))) { exitCompleted = true; break; }
      await delay(500);
    }
    assert.ok(exitCompleted, "queued command must complete in its own turn");
  } else await chat.ask([textInput("/agyoff")]);
  assert.equal(enabled(), false);
  assert.equal(receipts().length, 2);
  const third = await chat.ask([textInput("仅回复 THIRD-" + nonce)]);
  assert.ok(third.text.includes("THIRD-" + nonce));
  assert.equal(receipts().length, 2);
  assert.ok(!third.items.some(i => i.type === "mcpToolCall" && i.tool === "agy_submit" && i.result?.structuredContent?.kind === "message"));
  await writeFile(path.join(root, "result.json"), JSON.stringify({
    firstRelayed:true, legacyMigrated:true, sameAgySession:true, followupWithoutPrefix:true,
    bareCommandEnabled:true, explicitExit:true, nextTurnCodex:true, standalone, queuedDuringActiveReply:activeExit,
  }, null, 2));
  console.log("followup-exit-next-codex-confirmed");
} finally { db.close(); await chat.close(); }
