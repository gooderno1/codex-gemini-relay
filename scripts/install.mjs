import { readFile, stat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { executable, exec, macExecutable } from "../plugins/agy/lib/process.mjs";
import { subscriptionOnly } from "../plugins/agy/lib/antigravity.mjs";
import { kiroExecutable } from "../plugins/agy/lib/kiro-runtime.mjs";
import { crewInstall } from "../plugins/agy/lib/crew-runtime.mjs";
import { hookPluginId, hookStatus, setupHint } from "../plugins/agy/lib/routing.mjs";
import hookManifest from "../plugins/agy-hooks/.codex-plugin/plugin.json" with {type:"json"};
import { runtimeIssue } from "./runtime.mjs";
import { nativeStatus, prepareLegacy } from "./install-native.mjs";
import { macBoardStatus } from "./install-mac.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const market = "codex-agy-local";
const plugin = "agy@" + market;
const desktop = "scripts/install-desktop-skill.mjs";
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
const hookVersion = hookManifest.version;
export function manualSteps(hooks) {
  const steps = ["文件 → 新建窗口 / File → New Window"];
  if (hooks.status !== "ready" && hooks.status !== "not_checked") steps.push(hooks.hint || setupHint);
  return steps;
}
const flags = ["--check", "--dry-run", "--json", "--with-startup", "--skip-verify"];
const codexHome = () => process.env.CODEX_HOME || path.join(homedir(), ".codex");

async function optionalText(file) {
  try { return await readFile(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function sameRoot(source) {
  if (!source || !path.isAbsolute(source)) return false;
  const [a, b] = await Promise.all([source, root].map(dir => realpath(dir)));
  return path.relative(a, b) === "";
}

// Read the CLI-generated config for previews. Starting Codex even for "list"
// can create a temp directory. On apply, confirm the state with the CLI itself.
function configTable(text, prefix, key) {
  const names = [key, "'" + key + "'", '"' + key + '"'].map(k => "[" + prefix + "." + k + "]");
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => names.includes(line.trim()));
  if (start < 0) return null;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trimStart().startsWith("[")) break;
    body.push(line);
  }
  return body.join("\n");
}

async function fileStatus() {
  const config = await optionalText(path.join(codexHome(), "config.toml")) || "";
  const entry = configTable(config, "marketplaces", market);
  let source;
  if (entry !== null) {
    const literal = /^\s*source\s*=\s*'([^'\n]+)'\s*$/m.exec(entry);
    const basic = /^\s*source\s*=\s*("(?:\\.|[^"\\])*")\s*$/m.exec(entry);
    source = literal?.[1] ?? (basic && JSON.parse(basic[1]));
  }
  async function component(id, expected) {
    const enabled = configTable(config, "plugins", id);
    if (enabled !== null && /^\s*enabled\s*=\s*false\b/m.test(enabled)) return "disabled";
    const manifest = await optionalText(path.join(codexHome(), "plugins", "cache", market,
      id.split("@")[0], expected, ".codex-plugin", "plugin.json"));
    return manifest && JSON.parse(manifest).version === expected && enabled !== null ? "ready" : "needed";
  }
  return { market: entry === null ? "missing" : await sameRoot(source) ? "ready" : "conflict",
    plugin: await component(plugin, version), hookPlugin: await component(hookPluginId, hookVersion) };
}

async function findTool(name) {
  // Installation checks must never open a session, prepare a profile or start Crew.
  if (name === "kiro-cli") return kiroExecutable();
  if (name === "kiro-crew") return crewInstall().python;
  if (name === "codex" || name === "agy") {
    const binary = executable(name);
    if ((await stat(binary)).isFile()) return binary;
  }
  if (name === "git") {
    if (process.platform === "darwin") return macExecutable("git");
    const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    for (const dir of dirs) {
      const file = path.join(dir.replace(/^"|"$/g, ""), "git.exe");
      if ((await stat(file).catch(() => null))?.isFile()) return file;
    }
  }
  throw Error("missing tool");
}

async function run(binary, args) {
  const { stdout } = await exec(binary, args, { cwd: root, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}

const system = { platform: process.platform, node: process.versions.node,
  subscription: subscriptionOnly, findTool, fileStatus, run, sameRoot, hookStatus, nativeStatus, prepareLegacy, macBoardStatus };

export async function install(argv, host = system) {
  const steps = [];
  const clients = {};
  const add = (id, status, code = null, remedy = null) => steps.push({ id, status, code, remedy });
  const blocked = () => steps.some(s => s.status === "blocked" || s.status === "failed");
  const checking = argv.includes("--check"), preview = argv.includes("--dry-run");
  const mode = checking ? "check" : preview ? "dry-run" : "install";
  let hooks = {status:"not_checked", hint:"自动接待尚未核验。"};
  const done = () => ({ version, hookVersion, mode, ok: !blocked(), steps, clients, hooks, manualSteps: manualSteps(hooks) });
  if (argv.some(arg => !flags.includes(arg)) || (checking && preview)) {
    add("arguments", "blocked", "INVALID_OPTIONS", "Choose at most one of --check and --dry-run. Supported: " + flags.join(", "));
    return done();
  }

  if (!["win32", "darwin"].includes(host.platform)) add("platform", "blocked", "UNSUPPORTED_PLATFORM", "Run on Windows or macOS.");
  else add("platform", "ready");
  const issue = await runtimeIssue(host.node, host.sqlite);
  if (issue) add("node", "blocked", "NODE_SQLITE_REQUIRED", issue);
  else add("node", "ready");
  if (blocked()) return done();

  const bin = {};
  for (const name of ["git", "codex"]) {
    try { bin[name] = await host.findTool(name); add(name, "ready"); }
    catch { add(name, "blocked", "TOOL_MISSING", "Install or repair " + name + " and retry."); }
  }
  for (const [id, name] of [["agy", "agy"], ["kiro", "kiro-cli"], ["crew", "kiro-crew"]]) {
    if (id === "crew" && (host.platform !== "win32" || !bin["kiro-cli"])) {
      clients.crew = "skipped";
    } else {
      try { bin[name] = await host.findTool(name); } catch { /* Optional installation. */ }
      clients[id] = bin[name] ? "detected" : "missing";
    }
    add(name, clients[id]);
  }
  if (!bin.agy && !bin["kiro-cli"]) {
    add("clients", "blocked", "CLIENT_MISSING", "Install Antigravity CLI or Kiro CLI. Kiro Crew is optional.");
  }
  if (bin.agy) {
    try { await host.subscription(); add("subscription-config", "ready"); }
    catch {
      clients.agy = "blocked";
      add("subscription-config", bin["kiro-cli"] ? "warning" : "blocked", "SUBSCRIPTION_CONFIG",
        "Antigravity requires subscription-only settings. Check the provider, overage credits and metered API environment.");
    }
  } else add("subscription-config", "skipped");

  let state;
  try {
    state = await host.fileStatus();
    if (mode === "install" && !blocked()) {
      const { marketplaces } = JSON.parse(await host.run(bin.codex, ["plugin", "marketplace", "list", "--json"]));
      const entry = marketplaces.find(item => item.name === market);
      state.market = entry ? await host.sameRoot(entry.root) ? "ready" : "conflict" : "missing";
      if (state.market === "ready") {
        const { installed } = JSON.parse(await host.run(bin.codex, ["plugin", "list", "--marketplace", market, "--json"]));
        const status = (id,expected) => {
          const item = installed.find(p => p.pluginId === id && p.installed);
          return item && !item.enabled ? "disabled" : item?.version === expected ? "ready" : "needed";
        };
        if (state.plugin !== "disabled") state.plugin = status(plugin,version);
        if (state.hookPlugin !== "disabled") state.hookPlugin = status(hookPluginId,hookVersion);
      }
    }
    if (state.market === "conflict") add("marketplace", "blocked", "MARKETPLACE_CONFLICT", "This name belongs to another checkout. Keep it intact and choose the intended installation with the user.");
    else add("marketplace", state.market);
    if (state.plugin === "disabled") add("plugin", "blocked", "PLUGIN_DISABLED", "The plugin is disabled. Ask the user whether to enable it.");
    else add("plugin", state.plugin);
    add("hook-plugin", state.hookPlugin);
  } catch { add("registry", "blocked", "REGISTRY_UNREADABLE", "Inspect the configured marketplace and plugin locally with the Codex CLI before retrying."); }

  let entries;
  try {
    entries = JSON.parse(await host.run(process.execPath, [desktop, "--inspect"]));
    if (entries.includes("conflict")) add("desktop", "blocked", "DESKTOP_CONFLICT", "Keep customized prompts and skills. Resolve the same-name file with the user.");
    else add("desktop", entries.every(s => s === "ready") ? "ready" : "needed");
  } catch { add("desktop", "blocked", "DESKTOP_UNREADABLE", "Check access to the Codex prompts and Relay skill files."); }

  const native = host.platform==="win32" && host.nativeStatus;
  if (native) add("native-entry",state?.plugin==="ready"?await host.nativeStatus():"needed");
  const startup = argv.includes("--with-startup");
  let board;
  if (host.platform === "darwin" && !blocked()) {
    try {
      board = await host.macBoardStatus();
      if (["no-compiler", "upgrade-needs-compiler", "unsupported"].includes(board)) {
        const reason = board !== "unsupported"
          ? "Install the Command Line Tools with xcode-select --install, then run node scripts/install-mac.mjs install."
          : "The native board requires macOS 13 or later.";
        add("mac-board", startup || board === "upgrade-needs-compiler" ? "blocked" : "warning", "MAC_BOARD_UNAVAILABLE",
          reason + " The quota page is available via node scripts/quota-panel.mjs.");
      } else add("mac-board", board);
    } catch {
      add("mac-board", "blocked", "MAC_BOARD_CONFLICT", "Check the existing Mac board files and permissions. Custom files are preserved.");
    }
  }
  if (checking) return done();
  const actions = [];
  if (board === "needed") actions.push(["configure-mac-board", process.execPath, ["scripts/install-mac.mjs", "install"]]);
  if (state?.market === "missing") actions.push(["register-marketplace", bin.codex, ["plugin", "marketplace", "add", root]]);
  if (state?.plugin !== "ready" || state?.market !== "ready") actions.push(["install-plugin", bin.codex, ["plugin", "add", plugin, "--json"]]);
  if (state?.hookPlugin === "needed")
    actions.push(["install-hook-plugin", bin.codex, ["plugin", "add", hookPluginId, "--json"]]);
  if (native) actions.push(["configure-native", process.execPath, ["scripts/install-native.mjs"]]);
  if (host.platform === "darwin") actions.push(["configure-mac-worker", process.execPath, ["scripts/install-mac-worker.mjs"]]);
  if (entries?.some(s => s !== "ready")) actions.push(["install-desktop", process.execPath, [desktop]]);
  if (startup && host.platform === "darwin") actions.push(["configure-startup", process.execPath, ["scripts/install-mac.mjs", "login-on"]]);
  if (startup && host.platform === "win32") actions.push(["configure-startup", "powershell.exe", ["-NoProfile", "-NonInteractive", "-File", "scripts/card-startup.ps1"]]);
  if (!argv.includes("--skip-verify")) actions.push(["verify-tests", process.execPath, ["--test", "test/*.test.mjs"]]);
  for (const [id, binary, args] of actions) {
    if (blocked()) { add(id, "skipped"); continue; }
    if (preview) { add(id, "planned"); continue; }
    try {
      // Prepare the replacement before Codex removes the old cache. Repair
      // legacy pipes immediately, even if the CLI failed after removing it.
      const migrating = id === "install-plugin" || (id === "configure-native" && state.plugin === "ready");
      const restore = native && migrating && state.market === "ready"
        ? await host.prepareLegacy?.(() => add("legacy-connections", "warning", "SCAN_UNAVAILABLE",
          "Could not check existing Windows connections. Restart Codex if a previous chat reports Transport closed."))
        : null;
      try { await host.run(binary, args); }
      finally { await restore?.(); }
      if (id === "install-plugin" || id === "install-hook-plugin") {
        const [target, expected] = id === "install-plugin" ? [plugin,version] : [hookPluginId,hookVersion];
        const { installed } = JSON.parse(await host.run(bin.codex, ["plugin", "list", "--marketplace", market, "--json"]));
        if (!installed.some(p => p.pluginId === target && p.installed && p.enabled && p.version === expected)) throw Error();
      }
      add(id, "completed");
    } catch {
      if (id === "configure-mac-board") {
        add(id, "failed", "MAC_BUILD_FAILED", "Run node scripts/install-mac.mjs install to inspect the compiler diagnostics, then retry installation.");
      } else add(id, "failed", "STEP_FAILED", "Inspect this step locally. Resolve the failure and rerun --check before retrying; keep host trust and locks intact.");
    }
  }
  if (mode === "install" && !blocked()) hooks = await host.hookStatus(process.cwd(), undefined, true);
  return done();
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.includes("--check-hooks") && args.every(arg => ["--check-hooks","--json"].includes(arg))) {
    const hooks = await hookStatus(process.cwd(), undefined, true);
    console.log(args.includes("--json") ? JSON.stringify({hooks}) : hooks.hint || "三项接待 Hooks 已就绪。按已安装客户端使用 /agy 或 /kiro。");
    if (hooks.status !== "ready") process.exitCode = 1;
  } else {
    const result = await install(args);
    if (args.includes("--json")) console.log(JSON.stringify(result));
    else {
      for (const step of result.steps) console.log([step.id, step.status, step.code, step.remedy].filter(Boolean).join(" | "));
      console.log(result.manualSteps.join("\n"));
      const commands = ["agy","kiro"].filter(name => result.clients[name] === "detected").map(name => "/" + name);
      console.log("自动接待 Hooks | " + result.hooks.status +
        (result.hooks.status === "ready" ? " | 三项已就绪。可使用 " + commands.join(" 或 ") + "。" : ""));
    }
    if (!result.ok) process.exitCode = 1;
  }
}
