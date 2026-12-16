import { sha } from "./history.mjs";

// These are decoded image bytes sent by the relay, not a measurement of the
// CLI's private history or native tools. Reserve at least a third for those.
const ceiling = 16 * 1024 * 1024;
const bytes = image => Buffer.byteLength(image.data, "base64");
const indexes = new WeakMap();

export function imageIndex(snapshot) {
  // A single immutable snapshot is used for preflight and delivery. Hash the
  // actual bytes rather than trusting the position of a history reference.
  if (!indexes.has(snapshot)) {
    indexes.set(snapshot, new Map(snapshot.blocks.map(block =>
      [sha(Buffer.from(block.data, "base64")), block])));
  }
  return indexes.get(snapshot);
}

export function createMediaPlan(db, sessionId, snapshot, {
  stage, review = false, recovering = false, limitBytes,
} = {}) {
  const budget = Number.isSafeInteger(limitBytes) && limitBytes > 0
    ? Math.min(ceiling, Math.floor(limitBytes * 2 / 3)) : ceiling;
  const images = imageIndex(snapshot);
  const delivered = new Set(), previewed = new Set();
  let used = 0;
  // Old sessions have no ledger. Do not infer delivery from the Codex
  // transcript. Keep no image data, file paths or other message content here.
  const persistent = db && sessionId && images.size;
  if (persistent) {
    db.exec(`CREATE TABLE IF NOT EXISTS media_deliveries (
      agy TEXT NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL,
      PRIMARY KEY(agy,digest))`);
    for (const row of db.prepare("SELECT digest,bytes FROM media_deliveries WHERE agy=?").all(sessionId)) {
      if (row.digest.startsWith("preview:")) previewed.add(row.digest.slice(8));
      else delivered.add(row.digest);
      used += row.bytes;
    }
  }
  const turn = snapshot.turnIds?.at(-1);
  const user = snapshot.events.findLast(e => e.type === "userMessage" && (!turn || e.turn === turn));
  const current = [...new Set((user?.content ?? []).filter(p => p.type === "image" && images.has(p.sha256))
    .map(p => p.sha256))];
  const automatic = () => review || stage === "review" ? [] :
    current.filter(ref => !delivered.has(ref) && !previewed.has(ref));
  const size = ref => bytes(images.get(ref));
  const sum = refs => refs.reduce((n, ref) => n + size(ref), 0);
  const remaining = () => Math.max(0, budget - used);
  const shouldRotate = !recovering && !!sessionId && used > 0 && sum(automatic()) > remaining() && sum(current) <= budget;

  function acknowledge(refs, previews) {
    if (!refs.length) return;
    // A preview consumes budget but is never proof of original delivery.
    const rows = refs.map(ref => previews?.has(ref)
      ? ["preview:"+ref, bytes(previews.get(ref)), previewed, ref]
      : [ref, size(ref), delivered, ref]);
    if (persistent) {
      const insert = db.prepare("INSERT OR IGNORE INTO media_deliveries(agy,digest,bytes) VALUES(?,?,?)");
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const [key, count] of rows) insert.run(sessionId, key, count);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    for (const [, count, seen, ref] of rows) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      used += count;
    }
  }
  return {images, current, get auto(){return automatic();}, recovering, budget, remaining, size, sum,
    delivered, previewed, shouldRotate, acknowledge};
}

// The intake and self-execution stages may share one snapshot. Never extract
// the same batch twice in that submission or store its contents on disk.
const extracted = new WeakMap();
export async function extractBatches(snapshot, plan, refs, onBatch, stillActive) {
  const position = new Map(plan.current.map((ref, i) => [ref, i + 1]));
  const batches = [];
  for (const ref of refs) {
    const size = plan.size(ref);
    if (size > plan.budget) {
      snapshot.gaps.push("图片 " + ref + " 超出单批传输预算，未核验。");
      throw Object.assign(new Error("单张图片已超出可用传输预算，未核验。"), {code:"AGY_BATCH_FAILED"});
    }
    if (!batches.length || batches.at(-1).bytes + size > plan.budget)
      batches.push({refs:[], bytes:0});
    const batch = batches.at(-1);
    batch.refs.push(ref);
    batch.bytes += size;
  }
  if (!extracted.has(snapshot)) extracted.set(snapshot, new Map());
  const cache = extracted.get(snapshot), findings = [];
  for (const [offset, batch] of batches.entries()) {
    if (!stillActive()) throw new Error("当前任务的 agy 会话已被其他请求接管。");
    const index = offset + 1, total = batches.length;
    const key = batch.refs.join(",");
    const blocks = batch.refs.flatMap(ref => [
      {type:"text", text:(position.has(ref) ? "图片 " + position.get(ref) : "历史图片 " + (refs.indexOf(ref)+1)) +
        "（sha256 " + ref + "）"},
      plan.images.get(ref),
    ]);
    try {
      const text = cache.get(key) ?? await onBatch({...batch, blocks, index, total});
      if (typeof text !== "string" || !text.trim()) throw new Error("缺少分批核验结果。");
      cache.set(key, text);
      findings.push({index, refs:batch.refs, text});
    } catch (error) {
      if (error?.name === "AbortError" || ["AGY_MEDIA_LIMIT","AGY_INTERRUPTED"].includes(error?.code)) throw error;
      snapshot.gaps.push("图片第 " + index + "/" + total + " 批未完成核验，未提交汇总。");
      throw Object.assign(new Error("图片分批核验未完成，未提交汇总。"), {code:"AGY_BATCH_FAILED"});
    }
  }
  return findings;
}
