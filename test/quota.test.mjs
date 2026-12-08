import test from "node:test";
import assert from "node:assert/strict";
import { codexQuota, resetTime } from "../plugins/agy/lib/quota.mjs";
import { displayQuota } from "../plugins/agy/overlay/format.mjs";
test("a missing reset or a Unix-epoch placeholder never becomes a 1970 reset in the UI", () => {
  for (const value of [
    null,
    0,
    "",
    "invalid",
    Number.MAX_VALUE,
    "1970-01-01T00:00:00Z",
    "0001-01-01T00:00:00Z",
  ])
    assert.equal(resetTime(value), null);
  assert.equal(resetTime(1800000000), new Date(1800000000000).toISOString());
});

test("card preserves every returned window, real zero, unavailable amounts and provider errors", () => {
  const result = displayQuota({ checkedAt: "2026-12-02T11:00:00Z", providers: [
    { name: "agy", buckets: [
      { label: "Gemini Models · Weekly Limit Remaining", remaining: 0, reset: "2030-01-08T00:30:00.000Z" },
      { label: "Claude and GPT models · Five Hour Limit Remaining", remaining: null },
      { label: "New quota window", remaining: 87 },
    ] },
    { name: "Codex", error: "连接额度服务失败" },
  ] });
  assert.equal(result.checked, "2026-12-02T11:00:00Z");
  assert.deepEqual(result.groups[0].rows, [
    { label: "Gemini · 7 天", value: 0, reset: "2030-01-08T00:30:00.000Z" },
    { label: "Claude / GPT · 5 小时", value: null, reset: null },
    { label: "New quota window", value: 87, reset: null },
  ]);
  assert.equal(result.groups[0].manualResetsRemaining, null);
  assert.equal(result.groups[1].manualResetsRemaining, null);
  assert.deepEqual(result.groups[1].rows, [{ label: "连接额度服务失败", value: null, reset: null }]);
});

test("manual resets are account-level and independent of quota windows or spending credits", () => {
  const window = { usedPercent: 23, resetsAt: 1800000000, windowDurationMins: 300 };
  const rateLimits = { primary: window, secondary: { ...window, resetsAt: null, windowDurationMins: 10080 },
    credits: { hasCredits: true, balance: "9" } };
  for (const [availableCount, expected] of [[2, 2], [0, 0], [null, null], [-1, null], [1.5, null], [undefined, null]]) {
    const provider = { name: "Codex", ...codexQuota({
      rateLimits, rateLimitsByLimitId: { codex: rateLimits, other: { primary: window } },
      rateLimitResetCredits: { availableCount, credits: [{ status: "available" }] },
    }) };
    const [group] = displayQuota({ providers: [provider] }).groups;
    assert.equal(group.manualResetsRemaining, expected);
    assert.equal(group.rows.length, 3);
    assert.deepEqual(group.rows.map(row => row.reset), [resetTime(window.resetsAt), null, resetTime(window.resetsAt)]);
    assert.ok(group.rows.every(row => !Object.hasOwn(row, "manualResetsRemaining")));
  }
  const legacy = codexQuota({ rateLimits, rateLimitsByLimitId: {} });
  assert.equal(legacy.manualResetsRemaining, null);
  assert.equal(legacy.buckets.length, 2);
  assert.deepEqual(codexQuota({ rateLimitResetCredits: { availableCount: 1 } }), {
    manualResetsRemaining: 1, buckets: [],
  });
});
