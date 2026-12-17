// Windows integration check. Requires v0.8.2 through v0.8.5, v0.9.0 and v0.9.1 tags, Git and Codex CLI.
// Use real installers and native pipes, but no sign-in, model calls or trust changes.
import assert from "node:assert/strict";
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
const legacy = "0.8.2", firstWorker = "0.8.3", mediaWorker = "0.8.4", routedWorker = "0.8.5";
const first09 = "0.9.0", previous = "0.9.1";
assert.match(version,/^1\.1\.(0|[1-9]\d*)$/, "Revisit native upgrade coverage for a new worker generation");
const next = version.replace(/\d+$/, n => String(Number(n) + 1));
const files = ["plugins", "scripts", "desktop-prompts", "desktop-skills", ".agents", "package.json"];
const pages = [["ui.html", "main.html"], ["frontdesk.html", "frontdesk.html"]];
const snapshots = new Map();
const pipes = [];
const options = { cwd: root, windowsHide: true, timeout: 60000 };
for (const dir of [home, root, project]) await mkdir(dir);
Object.assign(process.env, {
  HOME: base, USERPROFILE: base, CODEX_HOME: home, LOCALAPPDATA: path.join(base, "local"),
  APPDATA: path.join(base, "roaming"), CODEX_AGY_DATA: path.join(base, "state"),
  CODEX_AGY_QUOTA_WORKER: "1", CODEX_AGY_CODEX_BINARY: codex, CODEX_AGY_BINARY: process.execPath,
  // Pre-0.9 workers can wait on output pipes inherited by the Codex CLI's
  // background marketplace refresh. This test only uses local tags and files.
  GIT_ALLOW_PROTOCOL: "file",
});
for (const key of ["CODEX_THREAD_ID", "CODEX_AGY_SESSION_ID", "PLUGIN_ROOT", "PLUGIN_DATA",
  "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI"])
  delete process.env[key];

async function unpack(tag) {
  const archive = path.join(base, tag + ".tar");
  await exec("git", ["archive", "--format=tar", "--output=" + archive, "v" + tag, "--", ...files], { ...options, cwd: repo });
  await exec("tar.exe", ["-xf", archive], options);
}

async function install(expected) {
  const snapshot = new Map();
  for (const [file, page] of pages)
    snapshot.set(page, await readFile(path.join(root, "plugins/agy", file), "utf8"));
  snapshots.set(expected, snapshot);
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
  assert.equal((await rpc.request("tools/list")).tools.length, expected.startsWith("1.1.") ? 13 : 7);
  return rpc;
}

// The bridge caches initialize and tools/list. Require agy_status to report
// the live worker version even when a pipe still serves its original UI.
async function check(rpc, expected, previousUI = expected) {
  let candidates = [expected, previousUI];
  for (const [, page] of pages) {
    const uri = "ui://codex-agy/" + page;
    const { contents: [item] } = await rpc.request("resources/read", { uri });
    assert.equal(item.uri, uri);
    assert.match(item.text, /<!doctype html>/i);
    candidates = candidates.filter(v => snapshots.get(v).get(page) === item.text);
    assert.ok(candidates.length, "Unknown or mixed snapshot for " + page);
  }
  const { structuredContent: state } = await rpc.request("tools/call", { name: "agy_status", arguments: { refresh: true } });
  assert.equal(state.active, false);
  assert.equal(state.bound, false);
  assert.equal(state.workerVersion, [legacy, firstWorker, mediaWorker].includes(expected) ? undefined : expected,
    "Unexpected agy_status worker on pipe " + rpc.child.pid);
  assert.equal(state.hooks.checks.length, 3);
  assert.ok(state.hooks.checks.every(h => h.status === "review_required"));
}

// Wait for actual child exit, not just an estimated idle interval.
async function idle() {
  const filter = pipes.map(p => "ParentProcessId = " + p.child.pid).join(" OR ");
  const started = Date.now();
  const script = `$ErrorActionPreference='Stop'
    for ($i=0; $i -le 60; $i++) {
      $live = @(Get-CimInstance Win32_Process -Filter '${filter}')
      if (!$live.Count) { exit 0 }
      if ($i -lt 60) { Start-Sleep -Milliseconds 250 }
    }
    $live | Select-Object Name,ParentProcessId,ProcessId,CreationDate,CommandLine | ConvertTo-Json
    throw "Workers did not exit while idle"`;
  await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], options);
  assert.ok(pipes.every(p => !p.closed && p.child.exitCode === null));
  console.log("Verified",pipes.length,"live pipes without workers in",Date.now()-started,"ms");
}

const marker = (v, page) => "\n<!-- snapshot " + v + " " + page + " -->\n";
async function mark(v) {
  for (const [file, page] of pages)
    await appendFile(path.join(root, "plugins/agy", file), marker(v, page));
}

try {
  await unpack(legacy);
  const original = await install(legacy);
  const old = await connect(original, legacy);
  await check(old, legacy);
  await idle();
  console.log("Legacy native connection idle with its worker stopped");

  // Leave the tagged worker byte-for-byte intact for the migration probe.
  await unpack(firstWorker);
  const initial = await install(firstWorker);
  assert.deepEqual(await readdir(cache(legacy)), ["server.mjs"]);
  const earlier = await connect(initial, firstWorker);
  await check(old, firstWorker);
  await check(earlier, firstWorker);
  await idle();
  console.log("Both tagged connections idle after the first upgrade");

  // Keep 0.8.3 active through 0.8.5's own compatibility patch. Delay opening
  // 0.8.4 until afterwards to also cover an unmodified, pre-routing package.
  await unpack(mediaWorker);
  const media = await install(mediaWorker);
  const server = config => path.join(config.args[2],"server.mjs");
  const originalMedia = await readFile(server(media));
  const originalFirst = await readFile(server(initial));
  await unpack(routedWorker);
  const routed = await install(routedWorker);
  const previousEntry = await readFile(server(initial));
  assert.ok(!previousEntry.equals(originalFirst));
  assert.ok((await readFile(server(media))).equals(originalMedia));
  const receivedPatch = await connect(routed,routedWorker);
  const originalRouted = await readFile(server(routed));
  const stock = await connect(media,mediaWorker);
  await check(stock,mediaWorker);
  await check(earlier,routedWorker,firstWorker);
  await check(receivedPatch,routedWorker);
  await idle();
  console.log("Tagged 0.8.5 routed the live 0.8.3 pipe, with 0.8.4 still unmodified");

  // Keep the actual released 0.9.0 and 0.9.1 bridges open. Before testing
  // the major boundary, prove that the old compatible patch path still works.
  await unpack(first09);
  const first09Config = await install(first09);
  const first09Pipe = await connect(first09Config, first09);
  assert.deepEqual(await readdir(cache(legacy)), ["server.mjs"]);
  assert.ok(!(await readFile(server(initial))).equals(previousEntry));
  assert.ok(!(await readFile(server(media))).equals(originalMedia));
  assert.ok(!(await readFile(server(routed))).equals(originalRouted));
  await check(first09Pipe, first09);
  await check(earlier, first09, firstWorker);
  await idle();

  const retained = new Map();
  async function remember(config) {
    for (const relative of ["server.mjs","lib/worker-route.mjs"]) {
      const file = path.join(config.args[2],relative);
      retained.set(file,await readFile(file));
    }
  }
  await remember(first09Config);
  await unpack(previous);
  const prior = await install(previous);
  const priorPipe = await connect(prior, previous);
  await remember(prior);
  await check(first09Pipe, previous, first09);
  await check(priorPipe, previous);
  await check(earlier, previous, firstWorker);
  await check(stock, previous, mediaWorker);
  await check(receivedPatch, previous, routedWorker);
  await check(old, previous, firstWorker);
  await idle();

  // 0.9 routes only within major zero. Once the 0.9 cache disappears the
  // old 0.8 bridges also resume their own snapshots, not a new 1.0 worker.
  async function checkRetained() {
    for (const [file,bytes] of retained)
      assert.ok((await readFile(file)).equals(bytes),"A released 0.9 worker was rewritten");
    for (const [pipe,release] of [[earlier,firstWorker],[stock,mediaWorker],[receivedPatch,routedWorker],
      [first09Pipe,first09],[priorPipe,previous]]) await check(pipe,release);
  }

  for (const name of files) await cp(path.join(repo, name), path.join(root, name), { recursive: true });
  await mark(version);
  const current = await install(version);
  assert.notEqual(current.args[2], prior.args[2]);
  await checkRetained();
  // 0.8.2 uses a cache forwarder, not a pinned worker. The host may have
  // retained it or removed it during installation. Check the exact target.
  const forwarder = path.join(cache(legacy),"server.mjs");
  const forwarded = await readFile(forwarder,"utf8");
  const known = [[initial,firstWorker],[media,mediaWorker],[routed,routedWorker],
    [first09Config,first09],[prior,previous],[current,version]];
  const linked = known.find(([config])=>forwarded === "// Codex agy legacy bridge\nimport "+
    JSON.stringify(pathToFileURL(server(config)).href)+";\n");
  assert.ok(linked,"Unexpected 0.8.2 bridge target");
  await check(old,linked[1]);
  await idle();
  // Simulate an interrupted migration after the main package was registered.
  await rename(cache(legacy),path.join(base,"unavailable-forwarder"));
  const repaired = await install(version);
  assert.equal(repaired.args[2], current.args[2]);
  assert.deepEqual(await readdir(cache(legacy)), ["server.mjs"]);
  await check(old, version);
  await checkRetained();
  const pinned = await connect(current, version);
  await check(pinned, version);
  await idle();
  console.log("Seven live pipes verified across the major upgrade, including five retained 0.x workers");

  for (const name of ["package.json", "plugins/agy/.codex-plugin/plugin.json", "plugins/agy/.mcp.json",
    "plugins/agy/ui.html", "plugins/agy/frontdesk.html", "plugins/agy/overlay/TrayHost.cs", "plugins/agy/overlay/WindowSettings.cs"]) {
    const file = path.join(root, name);
    const source = await readFile(file, "utf8");
    assert.ok(source.includes(version), "Missing version in " + name);
    await writeFile(file, source.replaceAll(version, next));
  }
  await mark(next);
  const latest = await install(next);
  assert.notEqual(latest.args[2], current.args[2]);
  assert.notEqual(latest.args[2], initial.args[2]);
  const fresh = await connect(latest, next);
  for (let pass = 0; pass < 2; pass++) {
    await checkRetained();
    await check(old, next);
    await check(pinned, next);
    await check(fresh, next);
    await idle();
  }
  console.log("Eight pipes resumed twice: five retained 0.x workers and three on",next);
} catch (error) {
  console.error("Upgrade check failed:", error.message, error.stdout?.slice(-1600));
  throw error;
} finally {
  await Promise.all(pipes.map(p => p.close()));
  const dir = await realpath(base);
  if (path.dirname(dir) === temp && /^relay-native-upgrade-[a-zA-Z0-9]{6}$/.test(path.basename(dir)))
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
