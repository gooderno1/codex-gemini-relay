function windowLabel(provider, label) {
  return String(label)
    .replace(provider === "Codex" ? /^codex\s*·\s*/i : /^$/, "")
    .replace(/Gemini Models/i, "Gemini")
    .replace(/Claude and GPT models/i, "Claude / GPT")
    .replace(/Weekly Limit Remaining/i, "7 天")
    .replace(/Five Hour Limit Remaining/i, "5 小时");
}

export function displayQuota(snapshot) {
  return {
    checked: snapshot.checkedAt,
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
