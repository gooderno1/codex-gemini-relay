import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { taskSnapshot, sha } from "../plugins/agy/lib/history.mjs";
const setup = async () => await mkdtemp(path.join(tmpdir(), "agy-unit-"));
const user = (id, content) => ({
  id,
  itemsView: "full",
  items: [{ id: id + "-msg", type: "userMessage", content }],
});
function rpc(root, pages) {
  return {
    request: async (method, params) =>
      method === "thread/read"
        ? { thread: { cwd: root } }
        : pages[Number(params.cursor || 0)],
  };
}
test("all turn pages, original changes, and exact image bytes remain available", async () => {
  const root = await setup();
  const payload = Buffer.from([0, 10, 128, 255]);
  const media = {
    type: "image",
    url: "data:image/png;base64," + payload.toString("base64"),
  };
  const turns = Array.from({ length: 31 }, (_, i) =>
    user("t" + i, [{ type: "text", text: "requirement " + i }, media]),
  );
  const r = await taskSnapshot(
    rpc(root, [
      { data: turns.slice(0, 25), nextCursor: "1" },
      { data: turns.slice(25), nextCursor: null },
    ]),
    "thread",
    root,
  );
  assert.equal(r.turnIds.length, 31);
  assert.equal(r.blocks.length, 1);
  assert.equal(r.events.at(-1).content[0].text, "requirement 30");
  assert.equal(r.events[0].content[1].sha256, sha(payload));
  assert.deepEqual(r.gaps, []);
});
test("wrong worktree cannot fetch thread or local attachment", async () => {
  const root = await setup(),
    other = await setup();
  const f = path.join(other, "secret.png");
  await writeFile(f, "fixture");
  const r = rpc(root, [
    {
      data: [user("one", [{ type: "localImage", path: f }])],
      nextCursor: null,
    },
  ]);
  await assert.rejects(
    () => taskSnapshot(r, "t", other),
    /another working directory/,
  );
  const v = await taskSnapshot(r, "t", root);
  assert.equal(v.blocks.length, 0);
  assert.equal(v.gaps.length, 1);
});
test("opaque images, unknown events and compacted history are explicit gaps", async () => {
  const root = await setup();
  const t = user("x", [{ type: "image", fileId: "opaque" }]);
  t.items.push(
    { type: "futureType", id: "u" },
    { type: "contextCompaction", id: "c" },
    { type: "reasoning", id: "private", content: ["internal"] },
  );
  const v = await taskSnapshot(
    rpc(root, [{ data: [t], nextCursor: null }]),
    "t",
    root,
  );
  assert.equal(v.gaps.length, 3);
  assert.ok(!JSON.stringify(v.events).includes("internal"));
});
test("repeated history cursor rejects instead of silently losing events", async () => {
  const root = await setup();
  await assert.rejects(
    () =>
      taskSnapshot(
        rpc(root, [
          { data: [], nextCursor: "1" },
          { data: [], nextCursor: "1" },
        ]),
        "t",
        root,
      ),
    /repeated/,
  );
});
