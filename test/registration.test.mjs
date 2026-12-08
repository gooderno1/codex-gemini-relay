import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { registry, claim, saveReply, frontdeskMode, changeFrontdesk } from "../plugins/agy/lib/registry.mjs";
import { requestedTask, skillFile } from "../plugins/agy/lib/invocation.mjs";
import { submit } from "../plugins/agy/lib/submit.mjs";
const textPart = (text) => ({ type: "text", text });
test("only an exact slash prefix or this selected skill opts in", () => {
  for (const prompt of [
    "普通消息",
    "讲讲 /agy",
    "/agyfoo hi",
    "/agy/quota",
    "`/agy hi`",
    "请解释\n/agy 示例",
    "    /agy code",
    "$agy 是什么",
  ]) {
    assert.equal(requestedTask([textPart(prompt)]), null, prompt);
  }
  assert.equal(requestedTask([textPart("/agy")]), "");
  assert.equal(requestedTask([textPart("{/agy}")]), "");
  assert.equal(requestedTask([textPart("输入{/agy}的时候")]), null);
  assert.equal(requestedTask([textPart("/agy\n甲\n乙")]), "甲\n乙");
  assert.equal(requestedTask([textPart("/agy　收到")]), "收到");
  assert.equal(
    requestedTask([textPart("工作"), { type: "skill", path: skillFile }]),
    "工作",
  );
  assert.equal(
    requestedTask([textPart("[$agy](" + skillFile + ") 工作")]),
    "工作",
  );
  assert.equal(
    requestedTask([
      textPart("工作"),
      { type: "skill", path: "/elsewhere/agy/SKILL.md" },
    ]),
    null,
  );
  assert.equal(
    requestedTask([textPart("[$agy](/elsewhere/agy/SKILL.md) 工作")]),
    null,
  );
});
test("frontdesk mode persists only in the chosen chat and stale toggles cannot override exit", async () => {
  process.env.CODEX_AGY_DATA = await mkdtemp(path.join(tmpdir(), "agy-mode-"));
  let db = registry(true);
  try {
    const initial = frontdeskMode(db, "A", "t");
    const enabled = changeFrontdesk(db, "A", "t", true, "begin", initial);
    db.close(); db = registry();
    assert.deepEqual(frontdeskMode(db, "A", "t"), enabled);
    assert.equal(frontdeskMode(db, "B", "t").active, false);
    assert.equal(frontdeskMode(db, "A", "other").active, false);
    const exited = changeFrontdesk(db, "A", "t", false, "end", enabled);
    assert.deepEqual(changeFrontdesk(db, "A", "t", false, "end", enabled), exited);
    assert.throws(() => changeFrontdesk(db, "A", "t", true, "begin", initial));
    assert.deepEqual(frontdeskMode(db, "A", "t"), exited);
  } finally { db.close(); }
});
test("an unbound call never opens a provider or reads a project", async () => {
  assert.equal((await submit("nonexistent-directory", {})).kind, "notice");
});
test("leases keep concurrent requests from sharing a turn or crossing roots", async () => {
  process.env.CODEX_AGY_DATA = await mkdtemp(path.join(tmpdir(), "agy-lease-"));
  const db = registry(true);
  try {
    const x = claim(db, "A", "t");
    assert.throws(() => claim(db, "A", "t"), /already/);
    const other = claim(db, "B", "t");
    assert.notEqual(x.lease, other.lease);
    const args = {
      root: "A",
      thread: "t",
      turn: "one",
      hash: "hash",
      answer: "original",
      digest: "digest",
      gaps: [],
      lease: x.lease,
    };
    assert.throws(() => saveReply(db, { ...args, lease: other.lease }), /Lost/);
    const id = saveReply(db, args);
    assert.match(id, /^[a-f0-9]{48}$/);
    assert.equal(
      db.prepare("SELECT answer FROM receipts WHERE id=?").get(id).answer,
      "original",
    );
  } finally {
    db.close();
  }
});
