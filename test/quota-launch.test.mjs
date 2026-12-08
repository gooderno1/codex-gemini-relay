import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

test("a Windows quota poll opts out of the agy updater only in the usage process", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "agy-quota-launch-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // Node stands in for both CLIs. The usage command reports the flag it received.
  await writeFile(path.join(cwd, "usage"), `
    if (process.argv[2] !== "--json") process.exit(2);
    const groups = [{ buckets: [{ name: process.env.AGY_CLI_DISABLE_AUTO_UPDATE }] }];
    console.log(JSON.stringify({ status: "SUCCESS", command: { data: { groups } } }));
  `);
  await writeFile(path.join(cwd, "app-server"), "");
  const module = new URL("../plugins/agy/lib/quota.mjs", import.meta.url);
  const probe = `
    import { quotas } from ${JSON.stringify(module.href)};
    const result = await quotas(process.cwd());
    console.log(JSON.stringify([result.providers[0].buckets[0].label, process.env.AGY_CLI_DISABLE_AUTO_UPDATE]));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe], {
    cwd, windowsHide: true,
    env: { ...process.env, CODEX_AGY_BINARY: process.execPath, CODEX_AGY_CODEX_BINARY: process.execPath,
      AGY_CLI_DISABLE_AUTO_UPDATE: "false" },
  });
  assert.deepEqual(JSON.parse(stdout), [process.platform === "win32" ? "true" : "false", "false"]);
});
