// agy can end a prompt normally at the protocol level while its executor
// reports a failure in the last text chunk. Never treat quoted JSON as one.
const mediaLine = /^(?:(?:⚠\uFE0F?\s*)?agent executor error: |Error: )?(?:generating and executing: )?(?:resolving message\[\d+\] media: )?mediaresolve: request inline media budget exceeded: request media exceeds limit (\d{1,12})$/i;

export function mediaFailure(text) {
  const body = String(text).trimEnd();
  const line = body.slice(body.lastIndexOf("\n")+1).trim();
  const match = mediaLine.exec(line);
  if (!match) return null;
  const bytes = Number(match[1]);
  const limit = bytes % (1024 * 1024) ? bytes + " 字节" : bytes / (1024 * 1024) + " MiB";
  return Object.assign(new Error("本次请求中的图片等媒体超过了 agy 的 " + limit + " 上限。"), {code:"AGY_MEDIA_LIMIT"});
}

export function checkAgyResponse(text) {
  const media = mediaFailure(text);
  if (media) throw media;
  if (/(?:^|\n)\s*⚠\uFE0F?\s*agent executor error: [^\n]+\s*$/iu.test(text))
    throw Object.assign(new Error("agy 执行器报错，未能生成最终答复。"), {code:"AGY_EXECUTOR_ERROR"});
}

const malformed = "agy 未返回可识别的答复或交办，本轮未执行新工作。";
const legacyFailure = "本轮 agy 接待未完成。" + malformed;

// Old workers recorded only a generic format error, never the ACP warning.
// Restrict that fallback to two consecutive failures in this exact chat.
export function recoveryReason(db, [root,thread,turn]) {
  const recent = db.prepare(`SELECT f.phase,f.error,r.gaps
    FROM frontdesk_flow f LEFT JOIN frontdesk_inputs i USING(root,thread,turn)
    LEFT JOIN receipts r ON r.root=f.root AND r.thread=f.thread AND r.turn=f.turn AND r.prompt_hash=i.user_hash
    WHERE f.root=? AND f.thread=? AND f.turn<>? AND f.phase<>'intake'
    ORDER BY f.rowid DESC LIMIT 2`).all(root,thread,turn);
  if (recent[0]?.phase === "final" && JSON.parse(recent[0].gaps ?? "[]").includes("AGY_MEDIA_LIMIT"))
    return "上一轮 agy 请求超过媒体上限。";
  if (recent.length === 2 && recent.every(r => r.phase === "failed" && r.error === legacyFailure))
    return "旧版连续两轮未取得有效回执，具体原因不明。";
  return "";
}

// Detach only the pointer, not the underlying conversation. A failed
// session/new or an interrupted recovery must not resurrect the bad session.
export function detachSession(db,key,hash,lease) {
  const [root,thread] = key;
  const saved = db.prepare(`UPDATE sessions SET agy=NULL WHERE root=? AND thread=? AND lease=? AND until_ms>?
    AND EXISTS(SELECT 1 FROM frontdesk_inputs WHERE root=? AND thread=? AND turn=? AND user_hash=?)`)
    .run(root,thread,lease,Date.now(),...key,hash);
  if (!saved.changes) throw new Error("本轮聊天状态已变更，已停止恢复。");
}

export function failureText(error, previousTools) {
  if (error.code === "AGY_MEDIA_LIMIT") {
    const evidence = previousTools
      ? "本轮已有工具记录，部分操作可能已生效。"
      : "本轮未取得完整结果。";
    return "本轮 agy 执行中断。" + error.message + evidence +
      "插件不会自动重跑。请在原聊天继续发送消息，下一轮将新建 agy 会话并保留 Codex 聊天记录。";
  }
  let cause = error.message;
  if (cause === malformed) cause = "agy 的回复格式无法识别。请先核对已有操作结果，避免重复执行。";
  else if (cause?.startsWith("Incomplete Antigravity turn:")) cause = "agy 没有返回完整答复。请先核对已有操作结果。";
  else if (cause?.startsWith("文件工具已停止。")) cause = "文件工具已停止。请核对已有操作结果。";
  else if (cause?.startsWith("无法显示 agy 等待提醒。")) cause = "无法显示 agy 等待提醒。";
  else if (error.code && error.code !== "AGY_EXECUTOR_ERROR")
    cause = "调用本地服务失败，请检查本机 agy 和 Codex 的运行状态。";
  return "本轮 agy 接待未完成。" + cause;
}
