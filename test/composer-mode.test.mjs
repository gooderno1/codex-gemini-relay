import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { registry, frontdeskMode, changeFrontdesk, claim, saveReply } from "../plugins/agy/lib/registry.mjs";

test("explicit exit preserves an accepted reply and rejects new work for this chat", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "agy-mode-"));
  const original = process.env.CODEX_AGY_DATA;
  process.env.CODEX_AGY_DATA = directory;
  const db = registry(true);
  t.after(() => {
    db.close();
    if (original === undefined) delete process.env.CODEX_AGY_DATA;
    else process.env.CODEX_AGY_DATA = original;
    rmSync(directory, {recursive:true,force:true});
  });
  const root = "d:\\project";
  const enable = thread => changeFrontdesk(db, root, thread, true, "enable", frontdeskMode(db, root, thread));
  const enabled = enable("one");
  const accepted = claim(db, root, "one", "running");
  changeFrontdesk(db, root, "one", false, "off", enabled);
  assert.equal(claim(db, root, "one", "following"), null);
  assert.ok(saveReply(db, {root,thread:"one",turn:"running",hash:"h",answer:"reply",digest:"d",gaps:[],lease:accepted.lease}));
  enable("two");
  assert.ok(claim(db, root, "two", "pre-dispatch"));
  assert.equal(claim(db, root, "one", "pre-dispatch"), null);
});
