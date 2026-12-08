import { openCodex } from "../plugins/agy/lib/process.mjs";
const cwd = process.cwd();
const rpc = await openCodex(cwd);
const filter = (name) => name === "agy-local";
try {
  const { thread } = await rpc.request("thread/start", {
    cwd,
    ephemeral: true,
  });
  const { data } = await rpc.request("mcpServerStatus/list", {
    threadId: thread.id,
    serverName: "agy-local",
    detail: "full",
  });
  const server = data.find((s) => filter(s.name));
  console.log(
    JSON.stringify({
      state: server?.runtimeStatus,
      error: server?.toolsError,
      tools: Object.keys(server?.tools || {}),
      resources: server?.resources?.map((x) => x.uri),
    }),
  );
  if (
    server?.runtimeStatus !== "connected" ||
    !server.tools.agy_open ||
    !server.tools.agy_status ||
    !server.tools.agy_submit ||
    !server.tools.agy_review ||
    !server.tools.agy_message ||
    !server.tools.agy_quota
  )
    process.exitCode = 1;
  const value = await rpc.request(
    "mcpServer/tool/call",
    {
      threadId: thread.id,
      server: "agy-local",
      tool: "agy_quota",
      arguments: {},
    },
    65000,
  );
  const result = value.result || value;
  const quota = result.structuredContent || result._meta?.view;
  console.log(
    JSON.stringify({
      quota: quota?.providers?.map((p) => ({
        provider: p.name,
        windows: p.buckets?.length,
        available: !p.error,
      })),
      resultKeys: Object.keys(value),
    }),
  );
  if (
    !["agy", "Codex"].every((name) =>
      quota?.providers?.some(
        (p) => p.name === name && !p.error && p.buckets?.length,
      ),
    )
  )
    process.exitCode = 1;
  const html = await rpc.request("mcpServer/resource/read", {
    threadId: thread.id,
    server: "agy-local",
    uri: "ui://codex-agy/main.html",
  });
  if (
    !JSON.stringify(html).includes("ui/initialize") ||
    server.tools.agy_quota?.title !== "订阅额度" ||
    !server.tools.agy_quota?._meta?.["openai/ui"]?.entrypoints?.some(
      (entry) => entry.type === "thread",
    )
  )
    process.exitCode = 1;
  console.log(
    JSON.stringify({
      html: JSON.stringify(html).includes("ui/initialize"),
      entrypoint: server.tools.agy_quota?._meta?.["openai/ui"]?.entrypoints,
    }),
  );
  const launcher = server.tools.agy_open;
  if (launcher?._meta?.ui?.resourceUri || launcher?._meta?.["openai/ui"]?.entrypoints?.length)
    throw new Error("开启接待仍绑定页面");
  console.log(JSON.stringify({opensPage:false}));
  for (const tool of ["agy_status", "agy_open", "agy_status"]) {
    const reply = await rpc.request("mcpServer/tool/call", {
      threadId: thread.id, server: "agy-local", tool, arguments: {},
    });
    const state = (reply.result ?? reply).structuredContent;
    if (state?.active !== false || (tool === "agy_open" && state?.kind !== "frontdesk"))
      throw new Error("空聊天缺少用户命令时模式应保持关闭");
  }
  console.log(JSON.stringify({blankChatModeRead: true, stillInactive: true}));
} finally {
  await rpc.close();
}
