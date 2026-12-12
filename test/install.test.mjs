import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, writeFile, readdir } from "node:fs/promises";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { install } from "../scripts/install.mjs";
import pkg from "../package.json" with {type:"json"};

function fixture(overrides = {}) {
  let registered = false, installed = false, copied = false;
  const writes = [];
  const host = {
    platform: "win32", node: "24.0.0", sqlite: async () => {}, subscription: async () => {},
    hookStatus: async () => ({status:"action_required", hint:"设置 → Hooks"}),
    findTool: async name => name, sameRoot: async () => true,
    fileStatus: async () => ({ market: registered ? "ready" : "missing", plugin: installed ? "ready" : "needed" }),
    async run(binary, args) {
      const command = args.join(" ");
      if (command.endsWith("--inspect")) return JSON.stringify(Array(4).fill(copied ? "ready" : "missing"));
      if (command === "plugin marketplace list --json") return JSON.stringify({ marketplaces: registered ? [{ name: "codex-agy-local", root: "fixture" }] : [] });
      if (command === "plugin list --marketplace codex-agy-local --json") return JSON.stringify({ installed: installed ? [{ pluginId: "agy@codex-agy-local", installed: true, enabled: true, version: pkg.version }] : [] });
      writes.push(command);
      if (command.startsWith("plugin marketplace add ")) registered = true;
      else if (command.startsWith("plugin add ")) installed = true;
      else if (command === "scripts/install-desktop-skill.mjs") copied = true;
      else if (command !== "npm test" && !command.endsWith("card-startup.ps1")) assert.fail("unexpected write");
    },
    ...overrides
  };
  return { host, writes };
}

test("check and dry-run report without writes; dry-run lists optional startup only when requested", async () => {
  const { host, writes } = fixture();
  for (const mode of ["--check", "--dry-run"]) {
    const result = await install([mode, "--json"], host);
    assert.equal(result.ok, true);
    assert.equal(result.hooks.status, "not_checked");
    assert.equal(result.steps.some(s => s.id === "configure-startup"), false);
    assert.equal(result.steps.some(s => s.id === "register-marketplace" && s.status === "planned"), mode === "--dry-run");
  }
  const preview = await install(["--dry-run", "--with-startup", "--skip-verify"], host);
  assert.ok(preview.steps.some(s => s.id === "configure-startup" && s.status === "planned"));
  assert.ok(!preview.steps.some(s => s.id === "verify-tests"));
  assert.deepEqual(writes, []);
});

test("apply and reapply: one registration, one plugin install, one copy; default verification on each run", async () => {
  const { host, writes } = fixture();
  const installed = await install([], host);
  assert.ok(installed.ok);
  assert.equal(installed.hooks.status, "action_required");
  assert.ok((await install([], host)).ok);
  assert.equal(writes.length, 5);
  assert.deepEqual(writes.slice(1), ["plugin add agy@codex-agy-local --json", "scripts/install-desktop-skill.mjs", "npm test", "npm test"]);
  const optIn = await install(["--with-startup", "--skip-verify"], host);
  assert.ok(optIn.ok);
  assert.ok(writes.at(-1).endsWith("card-startup.ps1"));
  assert.equal(optIn.manualSteps.length, 2);
  assert.ok(writes.every(s => !s.includes("hooks")));
});

test("missing tools, incompatible platform or Node, and billing settings stop writes", async () => {
  for (const [override, code] of [
    [{ platform: "linux" }, "UNSUPPORTED_PLATFORM"], [{ node: "22.0.0" }, "NODE_SQLITE_REQUIRED"],
    [{ findTool: async () => {throw Error();} }, "TOOL_MISSING"],
    [{ subscription: async () => {throw Error();} }, "SUBSCRIPTION_CONFIG"]
  ]) {
    const { host, writes } = fixture(override);
    const result = await install([], host);
    assert.equal(result.ok, false);
    assert.ok(result.steps.some(s => s.code === code));
    assert.deepEqual(writes, []);
  }
});

test("foreign marketplace, disabled plugin and customized desktop entries stop before changes", async () => {
  for (const code of ["MARKETPLACE_CONFLICT", "PLUGIN_DISABLED", "DESKTOP_CONFLICT"]) {
    const { host, writes } = fixture();
    host.sameRoot = async () => code !== "MARKETPLACE_CONFLICT";
    const read = host.run;
    host.run = async (binary, args) => {
      if (args.join(" ") === "plugin marketplace list --json") return JSON.stringify({ marketplaces: [{ name: "codex-agy-local", root: "other" }] });
      if (args.join(" ").startsWith("plugin list ")) return JSON.stringify({ installed: [{ pluginId: "agy@codex-agy-local", installed: true, enabled: code !== "PLUGIN_DISABLED" }] });
      if (args.includes("--inspect") && code === "DESKTOP_CONFLICT") return '["conflict"]';
      return read(binary, args);
    };
    const result = await install([], host);
    assert.ok(result.steps.some(s => s.code === code));
    assert.deepEqual(writes, []);
  }
});

test("failed marketplace registration stops subsequent actions", async () => {
  const { host, writes } = fixture();
  const original = host.run;
  host.run = (binary,args) => {
    if (args.join(" ").startsWith("plugin marketplace add ")) throw Error();
    return original(binary,args);
  };
  const result = await install([], host);
  assert.equal(result.ok, false);
  assert.ok(result.steps.some(s => s.id === "install-plugin" && s.status === "skipped"));
  assert.deepEqual(writes, []);
});

test("Mac install plans verification and rejects Windows login startup before any writes", async () => {
  const {host, writes} = fixture({platform:"darwin"});
  const preview = await install(["--dry-run"], host);
  assert.ok(preview.ok && preview.steps.some(s => s.id === "verify-tests" && s.status === "planned"));
  const unsupported = await install(["--with-startup"], host);
  assert.ok(!unsupported.ok && unsupported.steps.some(s => s.code === "WINDOWS_CARD_ONLY"));
  assert.deepEqual(writes, []);
});

test("CLI returns JSON without creating user files; checks real billing settings in an isolated profile", { skip: !["win32", "darwin"].includes(process.platform) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "relay-check-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, "codex"),
    GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GOOGLE_GENAI_USE_VERTEXAI: "", CODEX_AGY_CODEX_BINARY: process.execPath, CODEX_AGY_BINARY: process.execPath };
  const script = fileURLToPath(new URL("../scripts/install.mjs", import.meta.url));
  const invoke = flags => promisify(execFile)(process.execPath, [script, ...flags, "--json", "--skip-verify"], { env });
  for (const flag of ["--check", "--dry-run"]) {
    const result = JSON.parse((await invoke([flag])).stdout);
    assert.equal(result.ok, true);
    assert.deepEqual(await readdir(home), []);
  }
  const folder = path.join(home, ".gemini", "antigravity-cli");
  await mkdir(folder, {recursive:true});
  await writeFile(path.join(folder, "settings.json"), JSON.stringify({useG1Credits:true}));
  await assert.rejects(invoke(["--check"]), error => {
    assert.ok(JSON.parse(error.stdout).steps.some(s => s.code === "SUBSCRIPTION_CONFIG"));
    return error.code === 1;
  });
});

test("unknown flags and incompatible modes are rejected without probing or installing", async () => {
  for (const args of [["--check", "--dry-run"], ["--force"]]) {
    const result = await install(args, {});
    assert.equal(result.steps[0].code, "INVALID_OPTIONS");
  }
});
