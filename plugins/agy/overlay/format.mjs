function windowLabel(provider, label) {
  return String(label)
    .replace(provider === "Codex" ? /^codex\s*·\s*/i : /^$/, "")
    .replace(/Gemini Models/i, "Gemini")
    .replace(/Claude and GPT models/i, "Claude / GPT")
    .replace(/Weekly Limit Remaining/i, "7 天")
    .replace(/Five Hour Limit Remaining/i, "5 小时");
}

export function creditText(usage, scope = "本聊天") {
  if (!usage) return "尚无 Kiro 用量记录";
  function points(n) {
    if (!Number.isFinite(n) || n < 0) return "未返回";
    if (n > 0 && n < 0.0001) return "<0.0001";
    return String(Number(n.toFixed(4)));
  }
  return "上轮 " + points(usage.turnCredits) + " · " + scope +
    (usage.incomplete ? "已知 " : "累计 ") + points(usage.credits) + " 点";
}

export function displayQuota(snapshot) {
  return {
    checked: snapshot.checkedAt,
    ...(snapshot.kiro ? {kiro:creditText(snapshot.kiro, snapshot.kiro.scope==="thread" ? "本聊天" : "本机")} : {}),
    groups: snapshot.providers.map(({ name, error, buckets = [], manualResetsRemaining }) => ({
      name,
      manualResetsRemaining: error ? null : manualResetsRemaining ?? null,
      rows: buckets.length && !error
        ? buckets.map(({ label, remaining, reset }) => ({
            label: windowLabel(name, label),
            value: Number.isFinite(remaining) ? remaining : null,
            reset: reset ?? null,
          }))
        : [{ label: error || "暂无额度窗口", value: null, reset: null }],
    })),
  };
}
