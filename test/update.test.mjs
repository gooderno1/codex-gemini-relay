import assert from "node:assert/strict";
import test from "node:test";
import {latestRelease} from "../scripts/update.mjs";
import {readFile} from "node:fs/promises";
import pkg from "../package.json" with {type:"json"};
import {compareVersions, version} from "../plugins/agy/lib/version.mjs";

test("the package, plugin cache and UI resources use the same stable version", async () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.version, version);
  for (const file of ["frontdesk.html","ui.html",".mcp.json"]) {
    const source = await readFile(new URL("../plugins/agy/" + file, import.meta.url), "utf8");
    const marker = file === ".mcp.json" ? "'agy', '" + version + "'" : 'version: "' + version + '"';
    assert.ok(source.includes(marker), file + " version mismatch");
  }
});

test("select only complete stable tags and compare multi-digit versions numerically", () => {
  const oid = "a".repeat(40);
  const refs = ["v0.4.2","v0.4.11","v0.4.11^{}","v0.4.12-dev.2","v0.4.8","v1","v0.05.0"];
  assert.deepEqual(latestRelease(refs.map(ref => oid + "\trefs/tags/" + ref).join("\n")), {version:"0.4.11",object:oid});
  assert.throws(() => latestRelease(""), /正式版标签/);
});

test("a stable card replaces its development build and never downgrades a newer card", () => {
  assert.ok(compareVersions("0.4.1","0.4.1-dev.10") > 0);
  assert.ok(compareVersions("0.4.1-dev.2","0.4.1-dev.10") < 0);
  assert.ok(compareVersions("0.4.10","0.4.2") > 0);
  assert.equal(compareVersions("0.4.1","0.4.1"), 0);
});
