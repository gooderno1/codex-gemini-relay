import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

export const sha = (value) => createHash("sha256").update(value).digest("hex");
export async function rootKey(directory) {
  const resolved = await realpath(directory);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}
const imageTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
]);

export async function taskSnapshot(rpc, threadId, cwd, excluded = new Set()) {
  const root = await rootKey(cwd);
  const { thread } = await rpc.request("thread/read", { threadId });
  if ((await rootKey(thread.cwd)) !== root)
    throw new Error("The Codex thread belongs to another working directory");
  const turns = [];
  const gaps = [];
  const blocks = [];
  const seen = new Set();
  let cursor = null;
  const cursors = new Set();
  do {
    if (cursor && cursors.has(cursor))
      throw new Error("History cursor repeated");
    if (cursor) cursors.add(cursor);
    const page = await rpc.request("thread/turns/list", {
      threadId,
      cursor,
      limit: 25,
      sortDirection: "asc",
      itemsView: "full",
    });
    turns.push(...page.data.filter(turn=>!excluded.has(turn.id)));
    cursor = page.nextCursor;
  } while (cursor);
  async function attach(bytes, mimeType) {
    if (bytes.length > 12 * 1024 * 1024)
      throw new Error("Image exceeds the local transfer limit");
    const hash = sha(bytes);
    if (!seen.has(hash)) {
      blocks.push({ type: "image", mimeType, data: bytes.toString("base64") });
      seen.add(hash);
    }
    return { type: "image", sha256: hash, mimeType };
  }
  async function input(part) {
    if (part.type === "text") return { type: "text", text: part.text };
    if (part.type === "skill") return { type: "skill", name: part.name, path: part.path };
    if (part.type === "localImage") {
      const f = await realpath(part.path);
      const rel = path.relative(root, f);
      if (
        rel.startsWith(".." + path.sep) ||
        path.isAbsolute(rel) ||
        rel === ".."
      )
        throw new Error("Local image outside the registered workspace");
      const mime = imageTypes.get(path.extname(f).toLowerCase());
      if (!mime || (await stat(f)).size > 12 * 1024 * 1024)
        throw new Error("Unsupported image");
      return await attach(await readFile(f), mime);
    }
    if (part.type === "image") {
      const m =
        /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(
          part.url || "",
        );
      if (!m) throw new Error("Opaque hosted attachment");
      return await attach(Buffer.from(m[2], "base64"), m[1]);
    }
    throw new Error("Unsupported attachment type " + part.type);
  }
  const events = [];
  for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
    try {
      const rule = await realpath(path.join(root, name));
      if (path.dirname(await rootKey(rule)) !== root) {
        gaps.push("Project instructions outside workspace");
        break;
      }
      if ((await stat(rule)).size > 256 * 1024) {
        gaps.push("Project instructions exceed replay limit");
        break;
      }
      const text = await readFile(rule, "utf8");
      events.push({
        type: "projectInstructions",
        path: name,
        text,
        sha256: sha(text),
      });
      break;
    } catch (error) {
      if (error.code !== "ENOENT") {
        gaps.push("Could not read project instructions");
        break;
      }
    }
  }
  for (const turn of turns) {
    if (turn.itemsView && turn.itemsView !== "full")
      gaps.push("Incomplete turn " + turn.id);
    for (const item of turn.items || []) {
      if (["reasoning", "hookPrompt"].includes(item.type)) continue;
      const event = { turn: turn.id, id: item.id, type: item.type };
      if (item.type === "userMessage") {
        event.content = [];
        for (const p of item.content) {
          try {
            event.content.push(await input(p));
          } catch (e) {
            gaps.push(String(e.message));
            event.content.push({ type: p.type, available: false });
          }
        }
      } else if (item.type === "agentMessage" || item.type === "plan") {
        event.text = item.text;
        if (item.questions?.length) event.questions = item.questions;
      } else if (item.type === "commandExecution") {
        Object.assign(event, {
          command: item.command,
          status: item.status,
          exitCode: item.exitCode,
          output: item.aggregatedOutput,
        });
      } else if (item.type === "fileChange") {
        Object.assign(event, { status: item.status, changes: item.changes });
      } else if (item.type === "functionCallOutput") {
        Object.assign(event, { name: item.name, output: item.output });
      } else if (item.type === "mcpToolCall") {
        Object.assign(event, {
          server: item.server,
          tool: item.tool,
          arguments: item.arguments,
          status: item.status,
          content: item.result?.content,
          structuredContent: item.result?.structuredContent,
          error: item.error,
        });
      } else if (
        [
          "webSearch",
          "dynamicToolCall",
          "collabAgentToolCall",
          "userInput",
          "contextCompaction",
        ].includes(item.type)
      ) {
        if (item.type === "contextCompaction")
          gaps.push("Thread contains a compaction boundary");
        event.data = item;
      } else {
        gaps.push("Unmapped task event " + item.type);
        continue;
      }
      events.push(event);
    }
  }
  const json = JSON.stringify(events);
  return {
    events,
    blocks,
    gaps,
    digest: sha(json),
    turnIds: turns.map((t) => t.id),
  };
}
