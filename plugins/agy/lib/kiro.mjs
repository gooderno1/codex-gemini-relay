import { version } from "./version.mjs";
import { Rpc } from "./process.mjs";
import { cancelled, failure, inspectKiro, KiroFailure, modeId, prepareKiro } from "./kiro-runtime.mjs";

function problem(e) {
  if (e instanceof KiroFailure) return e;
  const message = String(e?.message ?? "");
  if (e?.name === "AbortError") return cancelled();
  if (/quota|insufficient credits|usage limit|out of credits/i.test(message)) return failure("QUOTA", "Kiro 额度不足，请核对账户用量。");
  if (/not logged|unauthenticated|sign[ -]?in|token expired/i.test(message)) return failure("AUTH", "Kiro 登录失效。");
  if (/timed out/i.test(message)) return failure("TIMEOUT", "Kiro 等待超时，未重发请求。");
  if (/protocol (process|output)|EPIPE|ECONNRESET/i.test(message)) return failure("DISCONNECTED", "Kiro 连接中断，请核对原回合，未重发请求。");
  return failure("FAILED", "Kiro CLI 操作失败，请检查客户端和登录状态。");
}

export async function probeKiro({ models = true, signal } = {}) {
  try {
    return await inspectKiro(await prepareKiro(), models, signal);
  } catch (e) {
    const { code, message } = problem(e);
    return { available: false, authenticated: false, models: [], defaultModel: null, code, error: message };
  }
}

const isolation = () => failure("ISOLATION", "无法确认 Kiro 纯文字隔离，已停止会话。");
const changedModel = () => failure("MODEL", "Kiro 指定模型不可用或实际模型不符，已停止会话。");
const changedUser = () => failure("ACCOUNT", "Kiro 账号已变化，无法继续旧会话。");
const disabled = ["memoryReflection", "sessionToolsMessaging", "sessionToolsAwareness", "sessionToolsCloud", "sessionToolsLocal"];

export async function openKiro(options = {}) {
  try {
    const runtime = await prepareKiro();
    const state = await inspectKiro(runtime, true, options.signal);
    if (state.error) throw Object.assign(new KiroFailure(state.error), { code: state.code });
    if (options.accountKey && options.accountKey !== state.accountKey) throw changedUser();
    const model = options.model || state.defaultModel;
    if (!state.models.some(m => m.id === model)) throw changedModel();
    return await connectKiro(runtime, { ...options, model, accountKey: state.accountKey });
  } catch (e) {
    throw problem(e);
  }
}

// Only the adapter can run its process. Callers receive a text conversation, never an RPC handle.
export async function connectKiro(runtime, { sessionId, model, accountKey, signal, onUsage }, Transport = Rpc) {
  if (signal?.aborted) throw cancelled();
  if (sessionId) await runtime.bind(sessionId, accountKey, model, false);
  const observed = new Map();
  let active, broken, ready = false, running = false;
  const rpc = new Transport(runtime.binary, ["acp", "--agent-engine=v3", "--workspace-trust=untrusted"], runtime.cwd, {
    env: runtime.env,
    onRequest(method) {
      interrupt(isolation());
      if (method === "session/request_permission") return { outcome: { outcome: "cancelled" } };
      throw isolation();
    },
    onEvent(method, data) {
      try { receive(method, data); } catch { interrupt(isolation()); }
    },
  });

  function interrupt(reason) {
    if (broken) return;
    broken = reason;
    if (active && !rpc.closed) {
      try { rpc.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }); } catch { /* Closing too. */ }
    }
    rpc.abort(reason);
    void rpc.close().catch(() => {});
  }
  const cancel = () => interrupt(cancelled());
  const close = async () => {
    signal?.removeEventListener("abort", cancel);
    if (running) cancel();
    ready = false;
    await rpc.close();
  };
  const checkConfig = (config, strict = false, allowAutopilot = false) => {
    if (!Array.isArray(config)) throw isolation();
    const values = new Map(config.map(o => [o.id, o.currentValue]));
    if (values.size !== config.length) throw isolation();
    if ((strict || values.has("model")) && values.get("model") !== model) throw changedModel();
    if ((strict || values.has("mode")) && values.get("mode") !== modeId) throw isolation();
    for (const id of allowAutopilot ? disabled : [...disabled, "autopilot"]) {
      if ((strict || values.has(id)) && values.get(id) !== "off") throw isolation();
    }
  };

  function receive(method, data) {
    const id = data?.sessionId;
    if (!id || sessionId && id !== sessionId) return;
    if (method === "_kiro/tools/didChange" || method === "_kiro/mcp/status") {
      const list = method === "_kiro/tools/didChange" ? data.tags : data.servers;
      if (!Array.isArray(list) || list.length !== 0) return interrupt(isolation());
      if (!observed.has(id)) observed.set(id, new Set());
      observed.get(id).add(method);
      return;
    }
    if (method !== "session/update") return;
    const update = data.update;
    const meta = update?._meta?.kiro;
    if (["tool_call", "tool_call_update"].includes(update?.sessionUpdate)) return interrupt(isolation());
    if (update?.sessionUpdate === "session_info_update" && meta?.kind === "turn_completion") {
      const replay = !ready || meta.replay === true;
      if (!replay && active) active.status = meta.status;
      if (active || replay) {
        for (const [index, item] of (meta.promptTurnSummaries ?? []).entries()) {
          if (item?.unit !== "credit" || !Number.isFinite(item.usage) || item.usage < 0) continue;
          const callback = active?.onUsage ?? onUsage;
          callback?.({ sessionId: id, turnId: meta.turnId, executionId: meta.executionId, index, credits: item.usage, replay });
        }
      }
    }
    if (!ready || meta?.replay) return;
    if (update?.sessionUpdate === "config_option_update") {
      try { checkConfig(update.configOptions); } catch (error) { interrupt(error); }
    }
    if (update?.sessionUpdate === "current_mode_update") interrupt(isolation());
    if (active && update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
      active.text += update.content.text;
    }
  }

  async function prompt(text, options = {}) {
    if (broken) throw broken;
    if (!ready) throw failure("CLOSED", "Kiro 会话已关闭。");
    if (running) throw failure("BUSY", "Kiro 正在处理上一轮。");
    if (typeof text !== "string" || !text.trim()) throw failure("INPUT", "Kiro 仅接受非空文本。");
    if (options.signal?.aborted || signal?.aborted) throw cancelled();
    running = true;
    const temporarySignal = options.signal === signal ? null : options.signal;
    temporarySignal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => interrupt(failure("TIMEOUT", "Kiro 请求超时，未重发。")), options.timeoutMs ?? 600000);
    try {
      if (await runtime.account(options.signal ?? signal) !== accountKey) throw changedUser();
      if (broken) throw broken;
      active = { text: "", onUsage: options.onUsage };
      const result = await rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, null);
      if (broken) throw broken;
      if (result?.stopReason !== "end_turn" || (active.status && active.status !== "success") || !active.text.trim()) {
        throw failure("INCOMPLETE", "Kiro 未正常完成本轮或未返回文本。");
      }
      return active.text;
    } catch (e) {
      interrupt(problem(e));
      throw broken;
    } finally {
      clearTimeout(timer);
      temporarySignal?.removeEventListener("abort", cancel);
      active = null;
      running = false;
    }
  }

  try {
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) throw cancelled();
    const hello = await rpc.request("initialize", {
      protocolVersion: 1, clientInfo: { name: "codex-relay", version }, clientCapabilities: {},
    });
    if (hello?.protocolVersion !== 1 || !hello.agentCapabilities?._meta?.kiro?.strictSessionLoad) throw isolation();
    const common = { cwd: runtime.cwd, mcpServers: [], additionalDirectories: [] };
    const create = !sessionId;
    if (!create && !hello.agentCapabilities.loadSession) throw isolation();
    const session = create
      ? await rpc.request("session/new", { ...common, _meta: { kiro: { modeId, modelId: model } } }, 60000)
      : await rpc.request("session/load", { ...common, sessionId }, 60000);
    if (create) sessionId = session.sessionId;
    if ((session.sessionId && session.sessionId !== sessionId) || observed.get(sessionId)?.size !== 2 || session.modes?.currentModeId !== modeId) throw isolation();
    let config = session.configOptions;
    checkConfig(config, true, true);
    if (config?.find(o => o.id === "autopilot")?.currentValue === "on") {
      ({ configOptions: config } = await rpc.request("session/set_config_option", { sessionId, configId: "autopilot", value: "off" }));
    }
    checkConfig(config, true);
    if (broken) throw broken;
    await runtime.bind(sessionId, accountKey, model, create);
    if (broken) throw broken;
    ready = true;
    return { sessionId, model, prompt, cancel, close };
  } catch (e) {
    await close();
    throw broken ?? problem(e);
  }
}
