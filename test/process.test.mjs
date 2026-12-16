import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { Rpc } from "../plugins/agy/lib/process.mjs";

test("RPC releases inherited output pipes only after server exit", { timeout: 10000 }, async t => {
  // Exercise both inherited streams before shutdown. Windows may clean up the
  // entire process tree on exit, so the test does not require an orphan.
  const helper = `
    process.on("disconnect", () => process.exit(0));
    console.error("helper stderr");
    console.log(JSON.stringify({ method: "helper stdout" }));
    process.send("ready");
  `;
  const server = `
    const lines = require("node:readline").createInterface({ input: process.stdin });
    lines.once("line", line => {
      const { id } = JSON.parse(line);
      const task = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}],
        { stdio: ["ignore", "inherit", "inherit", "ipc"], windowsHide: true });
      task.once("message", result => {
        task.unref();
        task.channel.unref();
        setTimeout(() => console.log(JSON.stringify({ id, result })), 100);
      });
    });
  `;
  const ready = Promise.withResolvers();
  const rpc = new Rpc(process.execPath, ["-e", server], process.cwd(), { onEvent: ready.resolve });
  t.after(() => rpc.close());
  const { stdout, stderr } = rpc.child;
  const released = [];
  for (const stream of [stdout, stderr]) {
    const unref = stream.unref.bind(stream);
    t.mock.method(stream, "unref", () => {
      released.push([stream === stdout ? "stdout" : "stderr", rpc.child.exitCode]);
      return unref();
    });
  }
  const logged = once(stderr, "data");
  assert.equal(await rpc.request("hooks/list", {}, 5000), "ready");
  assert.equal(await ready.promise, "helper stdout");
  assert.equal((await logged)[0].toString().trim(), "helper stderr");
  assert.deepEqual(released, []);
  await rpc.close();
  assert.deepEqual(released, [["stdout", 0], ["stderr", 0]]);
});
