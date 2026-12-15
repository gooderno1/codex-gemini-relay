import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { executable, Rpc } from "./process.mjs";
import { watchSilence } from "./prompt-wait.mjs";
import { checkAgyResponse, mediaFailure } from "./turn-errors.mjs";
import { version } from "./version.mjs";

export async function subscriptionOnly() {
  const file = path.join(
    homedir(),
    ".gemini",
    "antigravity-cli",
    "settings.json",
  );
  let settings;
  try {
    settings = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    settings = {};
  }
  if (
    settings.useG1Credits === true ||
    (settings.modelProvider && settings.modelProvider !== "antigravity")
  ) {
    throw new Error(
      "Antigravity subscription-only mode is required. Check the provider and AI credit overages.",
    );
  }
  if (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENAI_USE_VERTEXAI === "true"
  )
    throw new Error(
      "A metered Google provider is configured in the agent environment",
    );
}

export async function openAgy(
  cwd,
  {
    sessionId = null,
    permission = () => null,
    onTool = () => {},
    newSession = () => {},
    plan = false,
    relayOnly = false,
    nativeFrontdesk = false,
    waitLabel = path.basename(cwd),
  } = {},
) {
  await subscriptionOnly();
  let activeMessages = null, watcher;
  const args = ["acp", "--stdio"];
  if (!nativeFrontdesk) args.push("--sandbox");
  if (relayOnly || nativeFrontdesk) {
    const name = nativeFrontdesk ? "codex-agy-native-v1" : "codex-agy-frontdesk";
    const directory = path.join(homedir(), ".gemini", "config", "agents", name);
    const definition = await readFile(new URL(nativeFrontdesk ? "./native-agent.md" : "./frontdesk-agent.md", import.meta.url), "utf8");
    const file = path.join(directory, "agent.md");
    await mkdir(directory, {recursive:true});
    try {
      await writeFile(file, definition, {flag:"wx", mode:0o600});
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if ((await readFile(file, "utf8")).replaceAll("\r\n","\n") !== definition.replaceAll("\r\n","\n"))
        throw new Error("本机已有不同的同名前台定义，已保留原配置。");
    }
    args.push("--agent", name);
  }
  const rpc = new Rpc(executable("agy"), args, cwd, {
    onEvent(method, params) {
      if (method !== "session/update" || params.sessionId !== sessionId) return;
      const u = params.update || {};
      if (["agent_message_chunk","agent_thought_chunk","tool_call","tool_call_update","plan"].includes(u.sessionUpdate))
        watcher?.activity();
      if (
        u.sessionUpdate === "agent_message_chunk" &&
        u.content?.type === "text"
      )
        activeMessages?.push(u.content.text);
      if (["tool_call", "tool_call_update"].includes(u.sessionUpdate))
        onTool(u);
    },
    async onRequest(method, p) {
      if (method !== "session/request_permission")
        throw new Error("Unsupported ACP client operation");
      if (p.sessionId !== sessionId) return {outcome:{outcome:"cancelled"}};
      watcher?.activity();
      const option = await permission(p);
      watcher?.activity();
      return {
        outcome: option
          ? { outcome: "selected", optionId: option }
          : { outcome: "cancelled" },
      };
    },
  });
  try {
    const hello = await rpc.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "codex-agy", version },
      clientCapabilities: {},
    });
    const args = { cwd: path.resolve(cwd), mcpServers: [] };
    let session;
    if (sessionId) {
      const method = hello.agentCapabilities?.sessionCapabilities?.resume
        ? "session/resume"
        : "session/load";
      session = await rpc.request(method, { ...args, sessionId }, 60000);
    } else {
      session = await rpc.request("session/new", args, 60000);
      sessionId = session.sessionId;
      await newSession(sessionId);
    }
    if (plan) {
      const mode = session?.modes?.availableModes?.find(
        (m) => /^plan$/i.test(m.id) || /^plan$/i.test(m.name),
      );
      if (!mode)
        throw new Error(
          "Antigravity has no verified Plan mode in this session",
        );
      await rpc.request("session/set_mode", { sessionId, modeId: mode.id });
    }
    return {
      rpc,
      sessionId,
      capabilities: hello.agentCapabilities,
      session,
      async ask(blocks, timeout = null) {
        if (activeMessages) throw new Error("Another turn is active");
        activeMessages = [];
        try {
          const stopped = Promise.withResolvers();
          watcher = watchSilence(waitLabel, error => {
            stopped.reject(error);
            if (!rpc.closed) rpc.send({jsonrpc:"2.0", method:"session/cancel", params:{sessionId}});
            void rpc.close();
          });
          const result = await Promise.race([
            rpc.request("session/prompt", {sessionId, prompt:blocks}, timeout),
            stopped.promise,
          ]);
          const text = activeMessages.join("");
          checkAgyResponse(text);
          if (result.stopReason !== "end_turn" || !text.trim())
            throw new Error(
              "Incomplete Antigravity turn: " + result.stopReason,
            );
          return text;
        } catch (error) {
          const media = mediaFailure(error.message);
          if (media) throw media;
          if (rpc.closed && !error.code && /Protocol (output closed|process (?:exited|closed))/.test(error.message))
            error.code = "AGY_PROMPT_DISCONNECTED";
          throw error;
        } finally {
          watcher.clear();
          watcher = null;
          activeMessages = null;
        }
      },
      close: () => rpc.close(),
    };
  } catch (error) {
    await rpc.close();
    throw mediaFailure(error.message) ?? error;
  }
}
