// Windows integration check. Requires the local v0.8.2 tag, Git and Codex CLI.
// Use real installers and native pipes, but no sign-in, model calls or trust changes.
import assert from "node:assert/strict";
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exec, executable, Rpc } from "../plugins/agy/lib/process.mjs";
import { version } from "../plugins/agy/lib/version.mjs";

if (process.platform !== "win32") throw Error("Windows only");
const repo = fileURLToPath(new URL("../", import.meta.url));
const codex = executable("codex");
const temp = await realpath(tmpdir());
const base = await mkdtemp(path.join(temp, "relay-native-upgrade-"));
const root = path.join(base, "Relay checkout"), project = path.join(base, "合成项目 1");
const home = path.join(base, ".codex"), market = "codex-agy-local";
const cache = v => path.join(home, "plugins/cache", market, "agy", v);
const legacy = "0.8.2", next = version.replace(/\d+$/, n => String(Number(n) + 1));
const files = ["plugins", "scripts", "desktop-prompts", "desktop-skills", ".agents", "package.json"];
const pages = [["ui.html", "main.html"], ["frontdesk.html", "frontdesk.html"]];
const pipes = [];
const options = { cwd: root, windowsHide: true, timeout: 60000 };
for (const dir of [home, root, project]) await mkdir(dir);
Object.assign(process.env, {
  HOME: base, USERPROFILE: base, CODEX_HOME: home, LOCALAPPDATA: path.join(base, "local"),
  APPDATA: path.join(base, "roaming"), CODEX_AGY_DATA: path.join(base, "state"),
  CODEX_AGY_QUOTA_WORKER: "1", CODEX_AGY_CODEX_BINARY: codex, CODEX_AGY_BINARY: process.execPath,
});
for (const key of ["CODEX_THREAD_ID", "CODEX_AGY_SESSION_ID", "PLUGIN_ROOT", "PLUGIN_DATA",
  "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI"])
  delete process.env[key];

async function install(expected) {
  const { stdout } = await exec(process.execPath, ["scripts/install.mjs", "--json", "--skip-verify"], options);
  const report = JSON.parse(stdout);
  assert.ok(report.ok);
  assert.equal(report.version, expected);
  assert.equal(report.hooks.checks.length, 3);
  assert.ok(report.hooks.checks.every(h => h.status === "review_required"));
  const result = await exec(codex, ["plugin", "list", "--marketplace", market, "--json"], options);
  const main = JSON.parse(result.stdout).installed.filter(p => p.pluginId === "agy@" + market && p.installed);
  assert.deepEqual(main.map(p => p.enabled && p.version), [expected]);
  const config = JSON.parse(await readFile(path.join(cache(expected), ".mcp.json"), "utf8"));
  return config.mcpServers["agy-local"];
}

async function connect({ command, args }, expected) {
  assert.equal(args[0], "--mcp");
  const runtime = path.join(process.env.LOCALAPPDATA, "codex-agy", "runtime");
  assert.equal(path.dirname(command), runtime);
  assert.equal(args[1], process.execPath);
  if (expected === legacy) assert.equal(args[2], cache(legacy));
  else assert.equal(path.dirname(args[2]), runtime);
  const rpc = new Rpc(command, args, project);
  pipes.push(rpc);
  const hello = await rpc.request("initialize", { clientInfo: { name: "probe-upgrade" }, protocolVersion: "2025-06-18" });
  assert.equal(hello.serverInfo.version, expected);
  rpc.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal((await rpc.request("tools/list")).tools.length, 7);
  return rpc;
}

// Listing tools only exercises the cached catalog. Both reads and agy_status
// must start a Node worker and access files from the selected installation.
async function check(rpc, expected) {
  for (const [, page] of pages) {
    const uri = "ui://codex-agy/" + page;
    const { contents: [item] } = await rpc.request("resources/read", { uri });
    assert.equal(item.uri, uri);
    assert.match(item.text, /<!doctype html>/i);
    if (expected) assert.ok(item.text.endsWith(marker(expected, page)), "Wrong snapshot for " + page);
  }
  const { structuredContent: state } = await rpc.request("tools/call", { name: "agy_status", arguments: { refresh: true } });
  assert.equal(state.active, false);
  assert.equal(state.bound, false);
  assert.equal(state.hooks.checks.length, 3);
  assert.ok(state.hooks.checks.every(h => h.status === "review_required"));
}

// Wait for actual child exit, not just an estimated idle interval.
async function idle() {
  const filter = pipes.map(p => "ParentProcessId = " + p.child.pid).join(" OR ");
  const script = `$ErrorActionPreference='Stop'
    for ($i=0; $i -lt 40; $i++) {
      if (!(Get-CimInstance Win32_Process -Filter '${filter}')) { exit 0 }
      Start-Sleep -Milliseconds 200
    }
    throw "Workers did not exit while idle"`;
  await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], options);
  assert.ok(pipes.every(p => !p.closed && p.child.exitCode === null));
}

const marker = (v, page) => "\n<!-- snapshot " + v + " " + page + " -->\n";
async function mark(v) {
  for (const [file, page] of pages)
    await appendFile(path.join(root, "plugins/agy", file), marker(v, page));
}

try {
  const archive = path.join(base, "legacy.tar");
  await exec("git", ["archive", "--format=tar", "--output=" + archive, "v" + legacy, "--", ...files], { ...options, cwd: repo });
  await exec("tar.exe", ["-xf", archive], options);
  const original = await install(legacy);
  const old = await connect(original, legacy);
  await check(old);
  await idle();
  console.log("Legacy native connection idle with its worker stopped");

  for (const name of files) await cp(path.join(repo, name), path.join(root, name), { recursive: true });
  await mark(version);
  const current = await install(version);
  assert.deepEqual(await readdir(cache(legacy)), ["server.mjs"]);
  await check(old, version);
  await idle();
  // Simulate an interrupted migration after the main package was registered.
  await rename(cache(legacy),path.join(base,"unavailable-forwarder"));
  await install(version);
  await check(old, version);
  const pinned = await connect(current, version);
  await check(pinned, version);
  await idle();
  console.log("First upgrade: legacy connection recovered, snapshot connection idle");

  for (const name of ["package.json", "plugins/agy/.codex-plugin/plugin.json", "plugins/agy/.mcp.json"]) {
    const file = path.join(root, name);
    await writeFile(file, (await readFile(file, "utf8")).replaceAll(version, next));
  }
  await mark(next);
  const latest = await install(next);
  assert.notEqual(latest.args[2], current.args[2]);
  const fresh = await connect(latest, next);
  await check(old);
  await check(pinned, version);
  await check(fresh, next);
  await idle();
  await check(old);
  await check(pinned, version);
  await check(fresh, next);
  console.log("Second upgrade: all three pipes resumed, both pages and agy_status verified on each");
} finally {
  await Promise.all(pipes.map(p => p.close()));
  const dir = await realpath(base);
  if (path.dirname(dir) === temp && /^relay-native-upgrade-[a-zA-Z0-9]{6}$/.test(path.basename(dir)))
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
