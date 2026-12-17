import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { importFixture } from "./fixture-import.mjs";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { registry, changeFrontdesk, frontdeskMode } from "../plugins/agy/lib/registry.mjs";
import { admit } from "../plugins/agy/lib/workflow.mjs";

async function rejectedDecision(t, scenario) {
  const full=scenario==="mode", handoff=scenario==="handoff";
  const cwd = await mkdtemp(path.join(tmpdir(), "agy-assignment-"));
  const saved = {CODEX_HOME:process.env.CODEX_HOME, CODEX_AGY_DATA:process.env.CODEX_AGY_DATA};
  Object.assign(process.env, {CODEX_HOME:cwd, CODEX_AGY_DATA:path.join(cwd, "state")});
  const db = registry(true);
  t.after(async () => {
    delete globalThis.assignmentProbe;
    db.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(cwd, {recursive:true, force:true, maxRetries:3});
  });
  const root = await rootKey(cwd), threadId = randomUUID(), turns = [];
  const log = path.join(cwd, "sessions", "rollout-" + threadId + ".jsonl");
  await mkdir(path.dirname(log));
  await writeFile(log, JSON.stringify({type:"session_meta", payload:{id:threadId}}) + "\n");
  changeFrontdesk(db, root, threadId, true, "card", frontdeskMode(db, root, threadId), full);
  async function nextTurn(text) {
    const id = randomUUID();
    turns.push({id, itemsView:"full", items:[{type:"userMessage", id:randomUUID(), content:[{type:"text", text}]}]});
    await appendFile(log, [
      {type:"event_msg", payload:{type:"task_started", turn_id:id}},
      {type:"turn_context", payload:{turn_id:id, cwd, approval_policy:"never",
        sandbox_policy:{type:"danger-full-access"}, permission_profile:{type:"disabled"}}},
    ].map(row => JSON.stringify(row) + "\n").join(""));
    admit(db, [root, threadId, id], text);
    return {threadId, turnId:id};
  }

  const calls = [];
  const rejected = full ? {kind:"work", text:"转交合成任务", evidence:"tools"} :
    {kind:"self", instruction:"杜撰的指令"};
  globalThis.assignmentProbe = {
    host:async () => ({
      request:async (method, params) => method === "thread/read" ? {thread:{id:threadId, cwd, path:log}} :
        {data:params.sortDirection === "desc" ? turns.slice().reverse().slice(0, params.limit) : turns},
      close:async () => {},
    }),
    agent:async (_, opts) => {
      const sessionId = opts.sessionId ?? randomUUID();
      if (!opts.sessionId) await opts.newSession?.(sessionId);
      return {sessionId, close:async () => {}, ask:async blocks => {
        calls.push(opts.nativeFrontdesk);
        if (handoff && turns.length === 1) {
          const assignmentId=blocks[0].text.match(/"assignmentId":"(\w+)"/)?.[1];
          if (calls.length===1) return JSON.stringify({kind:"self",assignmentId});
          if (opts.nativeFrontdesk) {
            opts.onTool({kind:"edit",status:"completed",toolCallId:"example"});
            return JSON.stringify({kind:"work",assignmentId,text:"转交合成任务",evidence:"tools"});
          }
          assert.ok(opts.plan && opts.relayOnly && !opts.sessionId);
          assert.equal(await opts.permission({}),null);
          return '{"assigned":true}';
        }
        return JSON.stringify(turns.length === 1 ? rejected : {kind:"message", text:"下一轮正常。"});
      }};
    },
  };
  const {submit} = await importFixture(new URL("../plugins/agy/lib/submit.mjs?assignment=" + scenario, import.meta.url), {
    "./process.mjs":"export const openCodex=(...args)=>globalThis.assignmentProbe.host(...args)",
    "./antigravity.mjs":"export const openAgy=(...args)=>globalThis.assignmentProbe.agent(...args)",
  });
  const dispatch = t.mock.fn(() => { throw Error("Unexpected permission request"); });
  const invoke = (meta, review = null) => submit(cwd, meta, false, review, dispatch);
  const stats = meta => JSON.parse(db.prepare("SELECT stats FROM receipt_stats WHERE thread=? AND turn=?")
    .get(threadId, meta.turnId).stats);
  const meta = await nextTurn(handoff ? "本次由 agy 修改示例，不要移交其他人。" : "请修改这份示例。");
  const first = await invoke(meta);
  assert.equal(first.kind, "message");
  assert.equal(first.failure, "AGY_TURN_FAILED");
  if (handoff) {
    assert.match(first.text,/停止转交.*写入工具报告完成/);
    assert.doesNotMatch(first.text,/未切换到 agy 执行/);
  } else {
    assert.match(first.text, full ? /全量执行/ : /指派/);
    assert.match(first.text, full ? /拦截.*切换执行者/ : /未切换到 agy 执行/);
  }
  assert.doesNotMatch(first.text, /格式|杜撰的指令|转交合成任务/);
  const initial = stats(meta);
  assert.equal(initial.stage, handoff ? "assignment" : full ? "full" : "intake");
  assert.equal(initial.reason, scenario);
  assert.equal(initial.effects, handoff ? "written" : "none");
  assert.equal(initial.requests, handoff ? 3 : 1);
  assert.equal(initial.repairs, 0);
  assert.equal(initial.recoveries, 0);
  assert.equal(initial.cacheReads, 0);
  assert.deepEqual(await invoke(meta), first);
  assert.deepEqual(await invoke(meta, {workId:randomUUID(), outcome:"blocked", report:"cache"}), first);
  assert.deepEqual(stats(meta), {...initial, cacheReads:2});
  const expected=handoff ? [false,true,false] : [full];
  assert.deepEqual(calls, expected);
  assert.equal(db.prepare("SELECT count(*) AS n FROM native_attempts WHERE turn=?").get(meta.turnId).n, full || handoff ? 1 : 0);

  const next = await nextTurn("现在能回答了吗？");
  const answer = await invoke(next);
  assert.equal(answer.kind, "message");
  assert.equal(answer.text, "下一轮正常。");
  assert.equal(stats(next).reason, "ok");
  assert.deepEqual(calls, [...expected, full]);
  assert.equal(dispatch.mock.callCount(), 0);
}

test("an invented self assignment never starts execution or blocks the next turn", t => rejectedDecision(t, "assignment"));
test("full execution rejects delegation and caches the mode failure without replay", t => rejectedDecision(t, "mode"));
test("a permission attempt while checking delegation preserves prior write evidence and cannot trigger handoff", t => rejectedDecision(t, "handoff"));
