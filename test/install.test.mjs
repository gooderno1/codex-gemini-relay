import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, writeFile, readdir } from "node:fs/promises";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { install, manualSteps } from "../scripts/install.mjs";
import pkg from "../package.json" with {type:"json"};
import hooks from "../plugins/agy-hooks/.codex-plugin/plugin.json" with {type:"json"};

function fixture(overrides = {}) {
  let registered = false, installed = false, hooksInstalled = false, copied = false;
  const writes = [], verified = [];
  const host = {
    platform: "win32", node: "24.0.0", sqlite: async () => {}, subscription: async () => {},
    verifyCache: async (name, version) => { verified.push([name, version]); },
    hookStatus: async () => ({status:"action_required", hint:"设置 → Hooks"}),
    findTool: async name => { if (name.startsWith("kiro")) throw Error("optional"); return name; }, sameRoot: async () => true,
    fileStatus: async () => ({ market: registered ? "ready" : "missing", plugin: installed ? "ready" : "needed",
      hookPlugin: hooksInstalled ? "ready" : "needed" }),
    async run(binary, args) {
      const command = args.join(" ");
      if (command.endsWith("--inspect")) return JSON.stringify(Array(4).fill(copied ? "ready" : "missing"));
      if (command === "plugin marketplace list --json") return JSON.stringify({ marketplaces: registered ? [{ name: "codex-agy-local", root: "fixture" }] : [] });
      if (command === "plugin list --marketplace codex-agy-local --json") return JSON.stringify({ installed: [
        { pluginId: "agy@codex-agy-local", installed, enabled: true, version: pkg.version },
        { pluginId: "agy-hooks@codex-agy-local", installed: hooksInstalled, enabled: true, version: hooks.version }
      ] });
      writes.push(command);
      if (command.startsWith("plugin marketplace add ")) registered = true;
      else if (command.startsWith("plugin add agy-hooks@")) hooksInstalled = true;
      else if (command.startsWith("plugin add agy@")) installed = true;
      else if (command === "scripts/install-desktop-skill.mjs") copied = true;
      else if (command === "scripts/install-mac-worker.mjs") assert.ok(installed);
      else if (!command.endsWith("card-startup.ps1") && !command.startsWith("scripts/install-mac.mjs ")) assert.fail("unexpected write");
    },
    ...overrides
  };
  return { host, writes, verified };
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
  assert.ok(!preview.steps.some(s => s.id === "verify-install"));
  assert.deepEqual(writes, []);
});

test("apply and reapply verify installed components without launching developer tests", async () => {
  const { host, writes, verified } = fixture();
  const installed = await install([], host);
  assert.ok(installed.ok);
  assert.equal(installed.hooks.status, "action_required");
  assert.ok((await install([], host)).ok);
  assert.ok(installed.steps.some(s => s.id === "verify-install" && s.status === "completed"));
  assert.equal(writes.length, 4);
  assert.deepEqual(writes.slice(1), ["plugin add agy@codex-agy-local --json", "plugin add agy-hooks@codex-agy-local --json",
    "scripts/install-desktop-skill.mjs"]);
  const components = [["agy",pkg.version],["agy-hooks",hooks.version]];
  assert.deepEqual(verified, [...components, ...components]);
  const optIn = await install(["--with-startup", "--skip-verify"], host);
  assert.ok(optIn.ok);
  assert.equal(verified.length, 4);
  assert.ok(writes.at(-1).endsWith("card-startup.ps1"));
  assert.equal(optIn.manualSteps.length, 2);
  assert.ok(writes.every(s => !/trust|hooks\//.test(s)));
});

test("a release of the main plugin preserves both current and disabled hook packages", async () => {
  for (const enabled of [true,false]) {
    const {host,writes,verified}=fixture();
    await install([],host);
    writes.length=0;
    verified.length=0;
    const run=host.run;
    host.run=async (binary,args)=>{
      const result=await run(binary,args);
      if (args[1]!=="list") return result;
      const {installed}=JSON.parse(result);
      if(!writes.length) installed[0].version="0.7.2";
      installed[1].enabled=enabled;
      return JSON.stringify({installed});
    };
    const result=await install([],host);
    assert.equal(result.ok,true);
    assert.equal(result.steps.find(s=>s.id==="hook-plugin").status, enabled?"ready":"disabled");
    assert.deepEqual(writes,["plugin add agy@codex-agy-local --json"]);
    assert.deepEqual(verified.map(([name])=>name),enabled?["agy","agy-hooks"]:["agy"]);
  }
});

test("ready and unchecked installations do not instruct the user to review again", () => {
  for (const status of ["ready","not_checked"]) assert.doesNotMatch(manualSteps({status}).join(" "),/Hooks|审阅/);
  assert.match(manualSteps({status:"action_required"}).join(" "),/agy 接待 Hooks/);
});

test("a failed installed-file check names the component, preserves hook results and can be retried", async () => {
  for (const [broken, label] of [["agy","主插件"],["agy-hooks","Hooks 组件"],["native","Windows 原生入口"],["desktop","桌面命令和技能"]]) {
    let problem = broken;
    const {host,writes} = fixture({
      verifyCache: async name => { if (name === problem) throw Error("private cache path"); },
      nativeStatus: async () => problem === "native" ? "needed" : "ready",
    });
    const run = host.run;
    host.run = async (binary,args) => {
      if (args[0] === "scripts/install-native.mjs") return;
      if (args.includes("--inspect") && problem === "desktop" && writes.includes("scripts/install-desktop-skill.mjs"))
        return '["missing"]';
      return run(binary,args);
    };
    const result = await install([],host);
    assert.equal(result.ok,false);
    const failure = result.steps.find(step => step.status === "failed");
    assert.equal(failure.id,"verify-install");
    assert.equal(failure.code,"INSTALL_VERIFY_FAILED");
    assert.ok(failure.remedy.includes(label));
    assert.ok(!JSON.stringify(result).includes("private cache path"));
    assert.equal(result.hooks.status,"action_required");
    problem = null;
    writes.length = 0;
    assert.ok((await install([],host)).ok);
    assert.deepEqual(writes,[]);
  }
});

test("SQLite-capable runtimes verify installed files without npm", async () => {
  for (const node of ["22.13.0","22.23.1","23.4.0","24.0.0","25.2.1"]) {
    let probes = 0;
    const {host,verified} = fixture({node, sqlite:async()=>{probes++;}, findTool:async name=>{
      assert.notEqual(name,"npm");
      return name;
    }});
    assert.ok((await install([],host)).ok);
    assert.equal(probes,1);
    assert.equal(verified.length,2);
  }
});

test("old Node and unavailable SQLite report the running version before any writes", async () => {
  for (const node of ["22.12.0","23.3.0","24.0.0"]) {
    const {host,writes}=fixture({node,sqlite:async()=>{throw Error("disabled");}});
    const step=(await install([],host)).steps.find(s=>s.code==="NODE_SQLITE_REQUIRED");
    assert.ok(step.remedy.includes(node));
    assert.match(step.remedy,node==="24.0.0" ? /node:sqlite/ : /版本过低/);
    assert.match(step.remedy,/Update.cmd|scripts\/update.mjs/);
    assert.deepEqual(writes,[]);
  }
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

test("either CLI can install and repair the same plugin without probing the other subscription", async () => {
  for (const platform of ["win32","darwin"]) {
    for (const selected of [["agy"],["kiro-cli"],["agy","kiro-cli"],["kiro-cli","kiro-crew"],[]]) {
      let subscriptions = 0;
      const { host, writes } = fixture({
        platform, macBoardStatus: async () => "ready",
        findTool: async name => {
          if (!["codex","git",...selected].includes(name)) throw Error("absent");
          return name;
        },
        subscription: async () => { subscriptions++; },
      });
      const result = await install(["--skip-verify"], host);
      assert.equal(result.ok, selected.length > 0);
      assert.equal(subscriptions, selected.includes("agy") ? 1 : 0);
      assert.equal(result.clients.kiro === "detected", selected.includes("kiro-cli"));
      assert.equal(result.clients.crew === "detected", platform === "win32" && selected.includes("kiro-crew"));
      if (!selected.length) {
        assert.ok(result.steps.some(step => step.code === "CLIENT_MISSING"));
        assert.deepEqual(writes, []);
        continue;
      }
      assert.ok((await install(["--skip-verify"], host)).ok);
      assert.equal(writes.filter(action => action === "plugin add agy@codex-agy-local --json").length, 1);
      assert.ok(writes.every(action => !action.includes("kiro-cli") && !action.includes("kirocrew")));
    }
  }
});

test("an unsafe Antigravity setup stays blocked independently when Kiro is also installed", async () => {
  const {host,writes} = fixture({
    findTool: async name => name,
    subscription: async () => { throw Error("overage"); },
  });
  const result = await install(["--check"], host);
  assert.ok(result.ok);
  assert.equal(result.clients.agy, "blocked");
  assert.equal(result.clients.kiro, "detected");
  assert.ok(result.steps.some(step => step.code === "SUBSCRIPTION_CONFIG" && step.status === "warning"));
  assert.deepEqual(writes, []);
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

test("Mac install stages the native board before replacing the plugin and only opts into login on request", async () => {
  const {host, writes} = fixture({platform:"darwin", macBoardStatus:async () => "needed"});
  const preview = await install(["--dry-run"], host);
  assert.ok(preview.ok && preview.steps.some(s => s.id === "verify-install" && s.status === "planned"));
  assert.ok(preview.steps.some(s => s.id === "configure-mac-board" && s.status === "planned"));
  assert.ok(!preview.steps.some(s => s.id === "configure-startup"));
  assert.deepEqual(writes, []);
  assert.equal((await install(["--with-startup","--skip-verify"],host)).ok,true);
  assert.equal(writes[0],"scripts/install-mac.mjs install");
  assert.ok(writes.includes("scripts/install-mac-worker.mjs"));
  assert.equal(writes.at(-1),"scripts/install-mac.mjs login-on");
});

test("Mac without a compiler retains its CLI and does not register a broken login item", async () => {
  const {host,writes} = fixture({platform:"darwin",macBoardStatus:async () => "no-compiler"});
  const requested = await install(["--with-startup"],host);
  assert.ok(!requested.ok && requested.steps.some(s => s.code === "MAC_BOARD_UNAVAILABLE"));
  assert.deepEqual(writes,[]);
  const normal = await install([],host);
  assert.ok(normal.ok && normal.steps.some(s => s.id === "mac-board" && s.status === "warning"));
  assert.ok(writes.every(s => !s.includes("install-mac.mjs") && !s.includes("powershell")));
});

test("Mac upgrade without a compiler or with a custom board stops before replacing the plugin", async () => {
  for (const macBoardStatus of [async () => "upgrade-needs-compiler", async () => { throw Error("conflict"); }]) {
    const {host,writes} = fixture({platform:"darwin",macBoardStatus});
    const result = await install([],host);
    assert.ok(!result.ok && result.steps.some(s => s.id === "mac-board" && s.status === "blocked"));
    assert.deepEqual(writes,[]);
  }
});

test("CLI returns JSON without creating user files; checks real billing settings in an isolated profile", { skip: !["win32", "darwin"].includes(process.platform) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "relay-check-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, "codex"),
    GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GOOGLE_GENAI_USE_VERTEXAI: "", CODEX_AGY_CODEX_BINARY: process.execPath, CODEX_AGY_BINARY: process.execPath,
    CODEX_AGY_KIRO_BINARY: path.join(home, "missing") };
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
  env.CODEX_AGY_KIRO_BINARY = process.execPath;
  const combined = JSON.parse((await invoke(["--check"])).stdout);
  assert.deepEqual([combined.clients.kiro, combined.clients.agy], ["detected","blocked"]);
  assert.deepEqual(await readdir(home), [".gemini"]);
});

test("unknown flags and incompatible modes are rejected without probing or installing", async () => {
  for (const args of [["--check", "--dry-run"], ["--force"]]) {
    const result = await install(args, {});
    assert.equal(result.steps[0].code, "INVALID_OPTIONS");
  }
});
