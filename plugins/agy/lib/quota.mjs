import { exec, executable, openCodex } from "./process.mjs";
import { readModeRegistry } from "./registry.mjs";
import { kiroUsage } from "./kiro-state.mjs";

// Only local metering events are safe to read in a background refresh. Other
// clients share the subscription, so these totals cannot establish a balance.
export function localKiroUsage(root,thread) {
  const local = root === undefined && thread === undefined;
  if (!local && (!root || !thread)) return null;
  let db;
  try {
    db = readModeRegistry();
    const usage = db && kiroUsage(db,root,thread);
    return usage && {...usage,scope:local ? "local" : "thread"};
  } catch { return null; }
  finally { db?.close(); }
}
export function resetTime(value) {
  if (value == null || value === "") return null;
  const date = new Date(typeof value === "number" ? value * 1000 : Date.parse(value));
  return date.getTime() > 0 ? date.toISOString() : null;
}

export function codexQuota(response) {
  const limits = response.rateLimitsByLimitId && Object.keys(response.rateLimitsByLimitId).length
    ? response.rateLimitsByLimitId : { Codex: response.rateLimits };
  const count = response.rateLimitResetCredits?.availableCount;
  return {
    manualResetsRemaining: Number.isSafeInteger(count) && count >= 0 ? count : null,
    buckets: Object.entries(limits).flatMap(([name, limit]) =>
      [limit?.primary, limit?.secondary].filter(Boolean).map((w) => ({
        label:
          name +
          (Number.isFinite(w.windowDurationMins)
            ? " · " +
              (w.windowDurationMins % 1440 === 0
                ? w.windowDurationMins / 1440 + " 天"
                : w.windowDurationMins % 60 === 0
                  ? w.windowDurationMins / 60 + " 小时"
                  : w.windowDurationMins + " 分钟")
            : ""),
        remaining: Number.isFinite(w.usedPercent) ? 100 - w.usedPercent : null,
        reset: resetTime(w.resetsAt),
      })),
    ),
  };
}
export async function quotas(cwd,root,thread) {
  async function google() {
    const { stdout } = await exec(executable("agy"), ["usage", "--json"], {
      cwd,
      windowsHide: true,
      // On Windows the CLI's detached updater can open its own foreground terminal.
      env: process.platform === "win32"
        ? { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }
        : process.env,
      timeout: 25000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const data = JSON.parse(stdout);
    if (data.status !== "SUCCESS" || !Array.isArray(data.command?.data?.groups))
      throw new Error("未收到官方额度数据");
    const buckets = data.command.data.groups.flatMap((group) =>
      (group.buckets || []).map((b) => ({
        label: [group.name, b.name || b.window].filter(Boolean).join(" · "),
        remaining: Number.isFinite(b.remaining_fraction)
          ? Math.round(b.remaining_fraction * 100)
          : null,
        reset: resetTime(b.reset_time),
      })),
    );
    return { buckets, manualResetsRemaining: null };
  }
  async function openai() {
    const rpc = await openCodex(cwd);
    try {
      return codexQuota(await rpc.request("account/rateLimits/read"));
    } finally {
      await rpc.close();
    }
  }
  const results = await Promise.allSettled([google(), openai()]);
  function failure(error) {
    const raw = [error?.code, error?.stderr, error?.stdout, error?.message]
      .map((v) => (typeof v === "string" ? v : ""))
      .join(" ");
    if (
      /unauthenticated|not logged in|not signed in|credentials|authentication/i.test(
        raw,
      )
    )
      return "当前宿主未取得订阅登录";
    if (/eligibility|location is not supported/i.test(raw))
      return "服务返回地区资格限制";
    if (
      /ETIMEDOUT|deadline|network|proxy|dial tcp|timed out|connect/i.test(raw)
    )
      return "连接额度服务失败";
    if (
      /ENOENT|not found|executable unavailable|environment variable|APPDATA/i.test(
        raw,
      )
    )
      return "宿主缺少 CLI 或本机环境配置";
    return "额度命令失败，可稍后重试";
  }
  const kiro = localKiroUsage(root,thread);
  return {
    kind: "quota",
    ...(kiro ? {kiro} : {}),
    checkedAt: new Date().toISOString(),
    providers: results.map((r, i) =>
      r.status === "fulfilled"
        ? { name: i ? "Codex" : "agy", ...r.value }
        : { name: i ? "Codex" : "agy", error: failure(r.reason) },
    ),
  };
}
