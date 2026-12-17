import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { connectKiro } from "../plugins/agy/lib/kiro.mjs";
import { inspectKiro, kiroEnvironment, kiroExecutable, modeId, prepareKiro } from "../plugins/agy/lib/kiro-runtime.mjs";

const model = "vendor-1", accountKey = "hashed", id = "session";
const options = { model, accountKey };
const config = { model, mode: modeId, autopilot: "on", memoryReflection: "off", sessionToolsCloud: "off",
  sessionToolsLocal: "off", sessionToolsMessaging: "off", sessionToolsAwareness: "off" };
const list = obj => Object.entries(obj).map(([id, currentValue]) => ({ id, currentValue }));

function fake(overrides = {}) {
  const calls = [], usage = [], bound = [];
  const runtime = {
    binary: "official", env: { KIRO_HOME: "profile" }, cwd: "empty",
    account: async () => accountKey, bind: async (...args) => bound.push(args),
  };
  let events, blocked;
  const emit = (method, item) => events.onEvent(method, { sessionId: id, ...item });
  const update = (sessionUpdate, fields) => emit("session/update", { update: { sessionUpdate, ...fields } });
  const chunk = (text, extra) => update("agent_message_chunk", { content: { type: "text", text }, ...extra });
  const receipt = (turnId, status = "success") => update("session_info_update", { _meta: { kiro: {
    kind: "turn_completion", turnId, executionId: "e", status,
    promptTurnSummaries: [{ unit: "credit", usage: 0.015 }, { unit: "token", usage: 1 }, { unit: "credit", usage: -1 }],
  } } });
  class Transport {
    constructor(binary, args, cwd, params) {
      assert.equal(binary, "official");
      assert.deepEqual(args, ["acp", "--agent-engine=v3", "--workspace-trust=untrusted"]);
      assert.equal(cwd, runtime.cwd);
      assert.deepEqual(params.env, runtime.env);
      events = params;
    }
    send(message) { calls.push(message.method); }
    abort(error) { this.closed = true; blocked?.(error); }
    async close() { this.closed = true; }
    async request(method, params) {
      calls.push(method);
      if (method === "initialize") {
        assert.deepEqual(params.clientCapabilities, {});
        return { protocolVersion: 1, agentCapabilities: { loadSession: true,
          _meta: { kiro: { strictSessionLoad: overrides.strict ?? true } } } };
      }
      if (method === "session/load" || method === "session/new") {
        assert.deepEqual(params.mcpServers, []);
        assert.deepEqual(params.additionalDirectories, []);
        assert.equal(params.cwd, runtime.cwd);
        if (method === "session/load") {
          assert.equal(params.sessionId, id);
          chunk("historical");
          receipt("old");
        } else assert.deepEqual(params._meta.kiro, { modeId, modelId: model });
        emit("_kiro/tools/didChange", { tags: overrides.tools ?? [] });
        if (!overrides.noMcp) emit("_kiro/mcp/status", { servers: overrides.mcp ?? [] });
        return { sessionId: id, modes: { currentModeId: modeId }, configOptions: list({ ...config, ...overrides.initial }) };
      }
      if (method === "session/set_config_option") {
        assert.deepEqual(params, {sessionId: id, configId: "autopilot", value: "off"});
        return { configOptions: list({ ...config, autopilot: "off", ...overrides.final }) };
      }
      assert.equal(method, "session/prompt");
      assert.deepEqual(params, { sessionId: id, prompt: [{ type: "text", text: "task" }] });
      if (overrides.hang) return new Promise((_, reject) => { blocked = reject; });
      overrides.during?.({ events, update, emit });
      chunk("replayed", { _meta: { kiro: { replay: true } } });
      chunk(" answer"); chunk("! ");
      receipt("turn", overrides.status);
      return { stopReason: overrides.stop ?? "end_turn" };
    }
  }
  return {
    calls, usage, bound, runtime,
    open: extra => connectKiro(runtime, { ...options, onUsage: item => usage.push(item), ...extra }, Transport),
  };
}

test("Kiro subprocess strips credentials, configured endpoints, alternate profiles and project PATH", () => {
  const env = kiroEnvironment("private", { KIRO_API_KEY:"key", KIRO_HOME:"personal", KIRO_ENDPOINT:"outside",
    NODE_OPTIONS:"--require bad", PATH:"project", GOOGLE_API_KEY:"key", AWS_PROFILE:"prod", HOME:"user" });
  assert.deepEqual(Object.keys(env).sort(), ["HOME","KIRO_HOME","PATH"]);
  assert.equal(env.KIRO_HOME, "private");
  assert.doesNotMatch(env.PATH, /project/);
});

test("Kiro rejects relative overrides, unbound or reused IDs, wrong identities, changed models and profile tampering", async t => {
  const original = process.env.CODEX_AGY_KIRO_BINARY;
  const parent = await realpath(tmpdir()), base = await mkdtemp(path.join(parent, "relay-binding-"));
  t.after(async () => {
    if (original === undefined) delete process.env.CODEX_AGY_KIRO_BINARY;
    else process.env.CODEX_AGY_KIRO_BINARY = original;
    if (path.dirname(await realpath(base)) === parent && path.basename(base).startsWith("relay-binding-"))
      await rm(base, {recursive:true,force:true,maxRetries:3});
  });
  process.env.CODEX_AGY_KIRO_BINARY = "./kiro-cli";
  assert.throws(() => kiroExecutable(), {code:"KIRO_MISSING"});
  process.env.CODEX_AGY_KIRO_BINARY = process.execPath;
  const runtime = await prepareKiro(base);
  const reject = {code:"KIRO_ISOLATION"};
  await assert.rejects(runtime.bind(id, accountKey, model, false), reject);
  await runtime.bind(id, accountKey, model, true);
  await runtime.bind(id, accountKey, model, false);
  await assert.rejects(runtime.bind(id, accountKey, model, true), reject);
  await assert.rejects(runtime.bind(id, "other", model, false), reject);
  await assert.rejects(runtime.bind(id, accountKey, "other", false), reject);
  const bindings = path.join(base, "kiro-v1/bindings");
  const [marker] = await readdir(bindings);
  assert.match(marker, /^[a-f0-9]{64}$/);
  assert.match(await readFile(path.join(bindings, marker), "utf8"), /^[a-f0-9]{64}$/);
  const profile = path.join(runtime.env.KIRO_HOME, "agents", modeId + ".md");
  await writeFile(profile, "custom");
  await assert.rejects(prepareKiro(base), reject);
  assert.equal(await readFile(profile, "utf8"), "custom");
});

test("Kiro diagnostics use version, identity and the official model list, without a model prompt", async () => {
  const called = [];
  const runtime = {
    run: async args => {
      called.push(args.join(" "));
      return args[0] === "--version" ? "kiro-cli 3.12.0" : JSON.stringify({ default_model: model,
        models: [{ model_id: model, context_window_tokens: 200000, rate_multiplier: 1.3 }] });
    }, account: async () => accountKey,
  };
  const state = await inspectKiro(runtime, true);
  assert.deepEqual(state, { version: "3.12.0", available: true, authenticated: true, defaultModel: model, accountKey,
    models: [{ id: model, label: model, context: 200000, multiplier: 1.3 }] });
  assert.deepEqual(called, ["--version","chat --list-models --format json"]);
  runtime.account = async () => { throw Object.assign(Error("personal@example.test"), {code:"KIRO_INJECTED"}); };
  const failure = await inspectKiro(runtime, true);
  assert.equal(failure.code, "KIRO_AUTH");
  assert.doesNotMatch(JSON.stringify(failure), /personal/);
  assert.equal(called.length, 3);
  runtime.run = async () => "kiro-cli 3.11.0";
  assert.equal((await inspectKiro(runtime, true)).code, "KIRO_VERSION");
});

test("new and resumed text-only sessions require an exact binding, read back autopilot off and isolate replay", async () => {
  for (const sessionId of [undefined, id]) {
    const f = fake();
    const session = await f.open({ sessionId });
    const binding = [id, accountKey, model, !sessionId];
    assert.deepEqual(f.bound[0], binding);
    assert.equal(await session.prompt("task"), " answer! ");
    assert.deepEqual(f.calls, ["initialize",sessionId ? "session/load":"session/new","session/set_config_option","session/prompt"]);
    const live = { sessionId: id, turnId: "turn", executionId: "e", index: 0, credits: 0.015, replay: false };
    assert.deepEqual(f.usage, sessionId ? [{ ...live, turnId: "old", replay: true }, live] : [live]);
    await session.close();
    await assert.rejects(session.prompt("task"), {code:"KIRO_CLOSED"});
  }
});

test("no prompt on unknown isolation, substituted model, automatic actions, tools, memory or MCP", async () => {
  for (const options of [
    { strict: false }, { noMcp: true }, { tools: ["read"] }, { mcp: ["server"] },
    { initial: { mode: "default" } }, { final: { autopilot: "on" } }, { initial: { memoryReflection: "on" } },
    { initial: { sessionToolsCloud: "on" } }, { initial: { model: "auto" } }, { final: { model: "fallback" } },
  ]) {
    const f = fake(options);
    await assert.rejects(f.open(), { code: options.initial?.model || options.final?.model ? "KIRO_MODEL" : "KIRO_ISOLATION" });
    assert.equal(f.calls.includes("session/prompt"), false);
  }
});

test("permission requests, real-time inventory changes, and client operations stop the connection", async () => {
  for (const during of [
    ({events}) => assert.deepEqual(events.onRequest("session/request_permission"), { outcome: { outcome: "cancelled" } }),
    ({events}) => events.onRequest("fs/read_text_file"), ({events}) => events.onRequest("terminal/create"),
    ({emit}) => emit("_kiro/tools/didChange", { tags:["shell"] }),
    ({update}) => update("tool_call"), ({update}) => update("config_option_update", { configOptions: list({ autopilot:"on" }) }),
  ]) {
    const f = fake({ during });
    const session = await f.open();
    await assert.rejects(session.prompt("task"), { code: "KIRO_ISOLATION" });
    await assert.rejects(session.prompt("task"), { code: "KIRO_ISOLATION" });
    assert.deepEqual(f.calls.slice(-2), ["session/prompt", "session/cancel"]);
    await session.close();
  }
});

test("an account change stops before sending text, invalid or failed replies never become a receipt", async () => {
  const f = fake(), session = await f.open();
  f.runtime.account = async () => "changed";
  await assert.rejects(session.prompt("task"), { code: "KIRO_ACCOUNT" });
  assert.equal(f.calls.includes("session/prompt"), false);
  for (const options of [{ stop: "cancelled" }, {status:"error"}]) {
    const session = await fake(options).open();
    await assert.rejects(session.prompt("task"), { code: "KIRO_INCOMPLETE" });
  }
});

test("cancellation and timeouts poison the connection and do not retry a pending turn", async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const f = fake({hang:true});
    const session = await f.open();
    const result = session.prompt("task", {signal:controller.signal, timeoutMs:cancel ? 60000 : 20});
    await assert.rejects(session.prompt("task"), {code:"KIRO_BUSY"});
    if (cancel) controller.abort();
    await assert.rejects(result, {code:cancel ? "KIRO_CANCELLED":"KIRO_TIMEOUT"});
    assert.deepEqual(f.calls.slice(-2), ["session/prompt","session/cancel"]);
    await session.close();
  }
});
