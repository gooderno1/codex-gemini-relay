import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
import { quotas } from "./lib/quota.mjs";
import { lookupReceipt } from "./lib/receipt-info.mjs";
import { messageView, status, submit } from "./lib/submit.mjs";
import { executionRule } from "./lib/workflow.mjs";
import { startOverlay } from "./overlay/overlay.mjs";
import { version } from "./lib/version.mjs";
import { hasLiveNativeCalls, beginNative, cancelAllNative, nativeTask, performNative, waitNative } from "./lib/native-dispatch.mjs";
const uri = "ui://codex-agy/main.html",
  mime = "text/html;profile=mcp-app";
const frontdeskUri = "ui://codex-agy/frontdesk.html";
const noArgs = { type: "object", properties: {}, additionalProperties: false };
const meta = { ui: { resourceUri: uri }, "openai/outputTemplate": uri };
const tools = [
  {
    name: "agy_open",
    title: "开启 agy 接待",
    description: "单独 /agy 或 /agy 加换行【agy】开启本聊天的持续接待。直接返回状态。若附有任务，请调用 agy_submit。",
    inputSchema: noArgs,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  {
    name: "agy_status",
    title: "当前聊天的 agy 模式",
    description: "在本机核对本聊天接待开关及当前项目三项 Hooks。问安装后能否使用时传 refresh:true，根据 hooks.status 回答。ready 表示接待所需 Hooks 已就绪，action_required 或 unknown 时转述 hint。active 表示本轮接待状态。恢复聊天时先查状态，active 为 true 时将普通消息交给 agy_submit。",
    inputSchema: {type:"object", properties:{refresh:{type:"boolean"}}, additionalProperties:false},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "agy_submit",
    title: "agy 接单",
    description: "新任务用空参数接单。收到 kind=waiting 时立即以返回的 waitId 继续等待原调用。/agyoff 或 /agy off 退出。" + executionRule,
    inputSchema: {type:"object",properties:{waitId:{type:"string",format:"uuid"}},additionalProperties:false},
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: "agy_review", title: "交回 agy 验收",
    description: "把当前聊天当轮交办的实际结果、证据位置或阻塞原因交回原 agy 会话。返回 work 则继续本轮，返回 message 才向用户逐字汇报。",
    inputSchema: {type:"object", additionalProperties:false, required:["workId","report","outcome"], properties:{
      workId:{type:"string",format:"uuid"}, report:{type:"string",minLength:1},
      outcome:{type:"string",enum:["completed","blocked"]}}},
    annotations:{readOnlyHint:false,openWorldHint:true},
  },
  {
    name:"agy_perform", title:"执行 agy 已提出的本地操作",
    description:"仅承接 agy 返回的 native 工作项。在当前用户已授权该具体动作时传 run，超出授权或已拒绝时传 stop。action 必须与原请求完全相同。宿主拒绝本工具时停止。",
    inputSchema:{type:"object",additionalProperties:false,required:["ticket","action","decision"],properties:{
      ticket:{type:"string",format:"uuid"},action:{type:"object",required:["kind","input","locations"],properties:{
        kind:{type:"string"},input:{type:"object",additionalProperties:true},locations:{type:"array",items:{type:"object",additionalProperties:true}}}},
      decision:{type:"string",enum:["run","stop"]}}},
    annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true},
  },
  {
    name: "agy_message",
    description:
      "Read a previously generated Antigravity reply from this chat using its receipt.",
    inputSchema: {
      type: "object",
      properties: { receipt: { type: "string", pattern: "^[a-f0-9]{48}$" } },
      required: ["receipt"],
      additionalProperties: false,
    },
    _meta: meta,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "agy_quota",
    title: "订阅额度",
    description:
      "Read the official local Antigravity and Codex subscription limits.",
    inputSchema: noArgs,
    _meta: { ...meta, "openai/ui": { entrypoints: [{ type: "thread" }] } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];
function result(data, text) {
  return {
    content: [{ type: "text", text }],
    structuredContent: data,
    _meta: { view: data },
  };
}
let cache;
async function dispatch(method, p, observe) {
  switch (method) {
    case "initialize":
      if (!/^(?:verify|test|probe|codex-cli)(?:$|[-_])/i.test(p.clientInfo?.name ?? "")) void startOverlay(false,true).catch(() => {});
      return {
        protocolVersion: [
          "2025-11-25",
          "2025-06-18",
          "2025-03-26",
          "2024-11-05",
        ].includes(p.protocolVersion)
          ? p.protocolVersion
          : "2025-11-25",
        capabilities: { tools: {}, resources: {} },
        instructions: "单独 /agy 用 agy_open，附任务或已接待用 agy_submit，普通新回合先查 agy_status。询问安装后是否可用时，用 agy_status 的 refresh:true 复查，报告 hooks.status 和本聊天开关。三项就绪且普通消息收到 agy 回执后，才报告自动接待已实测。用户要求检查或更新本插件时，从 codex plugin marketplace list --json 找到 codex-agy-local 的 root，在该目录执行 node scripts/update.mjs --check --json；仅在用户要求更新时执行 node scripts/update.mjs --json。/agyoff 或 /agy off 退出。接待期间省略开场及进度播报。" + executionRule,
        serverInfo: { name: "codex-agy", version },
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools };
    case "resources/list":
      return { resources: [{ uri, name: "agy", mimeType: mime },
        { uri: frontdeskUri, name: "agy 对话", mimeType: mime }] };
    case "resources/templates/list":
      return { resourceTemplates: [] };
    case "resources/read":
      if (p.uri !== uri && p.uri !== frontdeskUri) throw new Error("Unknown resource");
      return {
        contents: [
          {
            uri: p.uri,
            mimeType: mime,
            text: await readFile(new URL(p.uri === frontdeskUri ? "./frontdesk.html" : "./ui.html", import.meta.url), "utf8"),
            _meta: {
              ui: {
                prefersBorder: true,
                csp: { connectDomains: [], resourceDomains: [] },
              },
              "openai/ui": {
                availableDisplayModes: ["inline", "fullscreen"],
                preferredDisplayMode: p.uri === frontdeskUri ? "fullscreen" : "inline",
              },
            },
          },
        ],
      };
    case "tools/call": {
      if (p.name === "agy_status" || p.name === "agy_open") {
        if (p.name === "agy_status") {
          const args = p.arguments || {};
          if (Object.keys(args).some(k => k !== "refresh") || ("refresh" in args && typeof args.refresh !== "boolean"))
            throw new Error("refresh must be a boolean");
          const state = {...await status(process.cwd(), p._meta, args.refresh), workerVersion:version};
          if (args.refresh && state.bound)
            state.latestReceipt = await lookupReceipt(process.cwd(),p._meta).catch(()=>undefined);
          return result(state, JSON.stringify(state));
        }
        if (Object.keys(p.arguments || {}).length) throw new Error("This tool takes no arguments");
        const view = await submit(process.cwd(), p._meta, true);
        return result(view, view.text);
      }
      if (p.name === "agy_submit") {
        if (Object.keys(p.arguments || {}).some(key => key !== "waitId")) throw new Error("未知接单参数。");
        const response = p.arguments && "waitId" in p.arguments
          ? await waitNative(p._meta,p.arguments.waitId,observe)
          : await runFrontdesk(p._meta,null,observe);
        return result(response, response.text);
      }
      if (p.name === "agy_perform") {
        const response = await performNative(p._meta,p.arguments,observe);
        return result(response,response.text);
      }
      if (p.name === "agy_review") {
        const review = p.arguments;
        if (!p._meta?.threadId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(review?.workId) ||
            typeof review.report !== "string" || !review.report.trim() || !["completed","blocked"].includes(review.outcome))
          throw new Error("验收需要当前聊天、有效的 workId、执行报告和执行状态。");
        const response = await runFrontdesk(p._meta, review, observe);
        return result(response,response.text);
      }
      if (p.name === "agy_quota") {
        if (!cache || Date.now() - cache.time > 12000) {
          cache = { time: Date.now(), promise: quotas(process.cwd()) };
        }
        const q = await cache.promise;
        return result(
          q,
          q.providers
            .map(
              (v) =>
                v.name +
                " " +
                (v.error ||
                  v.buckets
                    .map((b) => b.label + " " + (b.remaining ?? "—") + "%")
                    .join(", ")),
            )
            .join("\n"),
        );
      }
      if (p.name === "agy_message") {
        const key = p.arguments?.receipt;
        if (!/^[a-f0-9]{48}$/.test(key || ""))
          throw new Error("Invalid receipt");
        const found=await lookupReceipt(process.cwd(),p._meta,key).catch(()=>null);
        if (!found) throw new Error("Receipt unavailable");
        return result({...messageView(found.row),diagnostic:found.diagnostic},found.row.answer);
      }
      throw new Error("Unknown tool");
    }
    default:
      throw Object.assign(new Error("Method not found"), { code: -32601 });
  }
}
async function runFrontdesk(meta, review, observe) {
  if (!meta?.threadId) return submit(process.cwd(), meta, false, review);
  const task = nativeTask(meta);
  if (task) {
    if (task.view && (!meta.turnId || meta.turnId === task.turn) && await task.pending?.check()) return task.view;
    if (!task.view && (!meta.turnId || !task.turn || meta.turnId === task.turn))
      throw new Error("已有本聊天的 agy 接待正在处理。");
    task.cancel();
    await task.done.promise;
  }
  return beginNative(meta, (dispatch,signal,waits) => submit(process.cwd(),meta,false,review,dispatch,signal,waits), {observe});
}
export {dispatch, hasLiveNativeCalls, cancelAllNative};
export async function catalog() {
  const catalog = {};
  for (const method of ["initialize","tools/list","resources/list","resources/templates/list","ping"])
    catalog[method] = await dispatch(method,{clientInfo:{name:"probe-catalog"}});
  return catalog;
}
if (new URL(import.meta.url).search === "?mac-worker") {
  // Loaded by an existing transport. It owns stdin and all cancellation.
} else if (process.argv[2] === "--native-catalog") {
  process.stdout.write(JSON.stringify(await catalog()));
} else if (process.argv[2] === "--stdio-worker") {
  const {replacement} = await import("./lib/worker-route.mjs");
  const next = await replacement(import.meta.url, version);
  if (next) await import(next);
  else serve();
} else if (process.platform === "darwin") {
  const {macRuntime} = await import("./mac/runtime.mjs");
  serve(macRuntime(import.meta.url,version,{dispatch,hasLiveNativeCalls,cancelAllNative}));
} else serve();

function serve(mac) {
const lines = createInterface({ input: process.stdin });
const requests = new Map();
let received = 0, last = 0;
if (process.argv[2] === "--stdio-worker") {
  setInterval(() => {
    if (received && Date.now() - last >= 450 && !requests.size && !hasLiveNativeCalls())
      process.stdout.write("idle " + received + "\n");
  }, 250).unref();
}
lines.on("close", () => {
  for (const controller of requests.values()) controller.abort();
  cancelAllNative();
  mac?.close();
});
lines.on("line", async (line) => {
  received++; last=Date.now();
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  if (!("id" in req)) {
    if (req.method === "notifications/cancelled") requests.get(req.params?.requestId)?.abort();
    return;
  }
  try {
    const controller = new AbortController();
    const idle = requests.size === 0;
    requests.set(req.id,controller);
    const run = mac ? (await mac.acquire(idle)).dispatch : dispatch;
    if (controller.signal.aborted) return;
    const data = await run(req.method, req.params || {}, task => {
      if (controller.signal.aborted) task.cancel();
      else controller.signal.addEventListener("abort",task.cancel,{once:true});
    });
    mac?.completed(req,data);
    process.stdout.write(
      JSON.stringify({ jsonrpc: "2.0", id: req.id, result: data }) + "\n",
    );
  } catch (e) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: e.code === -32601 ? -32601 : -32602,
          message: String(e.message).slice(0, 240),
        },
      }) + "\n",
    );
  } finally { requests.delete(req.id); }
});
}
