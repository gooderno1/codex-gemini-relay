import { openCodex } from "../plugins/agy/lib/process.mjs";
import { readFile } from "node:fs/promises";
import path from "node:path";
export async function codexPrimary(
  cwd,
  {
    threadId = null,
    readOnly = false,
    fullAccessFixture = false,
    onApproval = () => "decline",
    tag = "context",
    proofTool = false,
    fixtureTools = [],
    confirmTool = null,
    useProjectInstructions = false,
    threadConfig,
    developerInstructions,
    turnTimeoutMs = 125000,
  } = {},
) {
  let pending = null;
  const approvals = [];
  const rpc = await openCodex(cwd, {
    onEvent(method, p) {
      if (!pending || p.threadId !== threadId) return;
      if (method === "item/completed") {
        const items = pending.items.get(p.turnId) ?? [];
        items.push(p.item);
        pending.items.set(p.turnId, items);
      }
      if (method === "turn/completed") {
        pending.completed.set(p.turn.id, p.turn);
        if (p.turn.id === pending.turnId) pending.resolve(p.turn);
      }
    },
    async onRequest(method, p) {
      if (method === "item/tool/call" && p.threadId === threadId) {
        const tool = fixtureTools.find(t => t.name === p.tool);
        if (tool) {
          try {
            const value = await tool.run(p.arguments);
            return {contentItems:[{type:"inputText",text:value}],success:true};
          } catch (error) {
            return {contentItems:[{type:"inputText",text:error.message}],success:false};
          }
        }
      }
      if (
        proofTool &&
        method === "item/tool/call" &&
        p.threadId === threadId &&
        p.tool === "read_fixture_proof" &&
        Object.keys(p.arguments || {}).length === 0
      ) {
        return {
          contentItems: [
            {
              type: "inputText",
              text: await readFile(path.join(cwd, "proof.txt"), "utf8"),
            },
          ],
          success: true,
        };
      }
      if (
        method === "item/commandExecution/requestApproval" ||
        method === "item/fileChange/requestApproval"
      ) {
        const decision = onApproval(method, p);
        approvals.push({
          method,
          decision,
          command: p.command || null,
          reason: p.reason || null,
        });
        return { decision };
      }
      if (method === "item/permissions/requestApproval") {
        approvals.push({ method, decision: "empty" });
        return { permissions: {}, scope: "turn" };
      }
      if (
        confirmTool &&
        (method === "item/tool/requestUserInput" ||
          method === "tool/requestUserInput" ||
          method === "mcpServer/elicitation/request")
      )
        return confirmTool(method, p);
      throw new Error("Unexpected request");
    },
  });
  try {
    const account = await rpc.request("account/read", { refreshToken: false });
    if (!String(account.account?.type).toLowerCase().includes("chatgpt"))
      throw new Error(
        "Live probe requires the locally signed-in ChatGPT account",
      );
    const settings = {
      cwd,
      ...(threadConfig ? {config:threadConfig} : {}),
      approvalPolicy: fullAccessFixture ? "never" : "on-request",
      approvalsReviewer: "user",
      sandbox: fullAccessFixture ? "danger-full-access" : readOnly ? "read-only" : "workspace-write",
    };
    const dynamicTools = fixtureTools.map(({run, ...definition}) => ({type:"function",...definition}));
    if (proofTool) dynamicTools.push(
            {
              type: "function",
              name: "read_fixture_proof",
              description:
                "Return the actual text of the one pre-authorized public proof.txt test fixture.",
              inputSchema: {
                type: "object",
                properties: {},
                additionalProperties: false,
              },
            });
    const extra = dynamicTools.length ? {dynamicTools} : {};
    const cfg = threadId
      ? await rpc.request("thread/resume", { threadId, ...settings })
      : await rpc.request("thread/start", {
          ...settings,
          ...extra,
          ...(useProjectInstructions
            ? {}
            : {
                developerInstructions: developerInstructions ??
                  "You are a top-level Codex agent in a small verification fixture. Work only on explicitly requested fixture files. When an operation is denied, report it and stop that operation. Use no other agents. For the context probe answer concisely. Never use alternate methods after denial.",
              }),
        });
    threadId = cfg.thread.id;
    if (!cfg.thread.name)
      await rpc
        .request("thread/name/set", {
          threadId,
          name: "codex-agy prototype · " + tag,
        })
        .catch(() => {});
    return {
      rpc,
      threadId,
      model: cfg.model,
      source: cfg.thread.source,
      approvals,
      async ask(input) {
        if (pending) throw new Error("Concurrent test turns");
        let resolve;
        const done = new Promise((r) => {
          resolve = r;
        });
        pending = { items: new Map(), completed: new Map(), resolve };
        let timer;
        try {
          const { turn } = await rpc.request(
            "turn/start",
            { threadId, input, effort: "low" },
            45000,
          );
          pending.turnId = turn.id;
          if (pending.completed.has(turn.id)) resolve(pending.completed.get(turn.id));
          const final = await Promise.race([
            done,
            new Promise((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("Model turn timed out")),
                turnTimeoutMs,
              );
            }),
          ]);
          if (final.status !== "completed")
            throw new Error(
              "Codex " +
                final.status +
                ": " +
                (final.error?.message || "").slice(0, 300),
            );
          const items = pending.items.get(turn.id) ?? final.items;
          const messages = items.filter((i) => i.type === "agentMessage");
          const text = messages.at(-1)?.text || "";
          if (!text.trim()) throw new Error("No Codex answer");
          return { turnId: turn.id, text, items };
        } catch (error) {
          await rpc
            .request(
              "turn/interrupt",
              { threadId, turnId: pending.turnId || "" },
              1800,
            )
            .catch(() => {});
          throw error;
        } finally {
          clearTimeout(timer);
          pending = null;
        }
      },
      async close() {
        await rpc.close();
      },
    };
  } catch (error) {
    await rpc.close();
    throw error;
  }
}
export const textInput = (text) => ({ type: "text", text, text_elements: [] });
