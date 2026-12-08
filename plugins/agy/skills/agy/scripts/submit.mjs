import { submit } from "../../../lib/submit.mjs";

// Older, already-open chats can invoke this local entry when their tool list predates installation.
try {
  let review = null;
  if (process.argv[2] === "--review") {
    process.stdin.setEncoding("utf8");
    let input = "";
    for await (const part of process.stdin) input += part;
    review = JSON.parse(input);
    if (typeof review?.workId !== "string" || !review.report?.trim() || !["completed","blocked"].includes(review.outcome))
      throw new Error("验收输入需要 workId、outcome 和 report。");
  }
  const view = await submit(process.cwd(), {
    threadId: process.env.CODEX_THREAD_ID,
    turnId: process.env.CODEX_TURN_ID,
  }, false, review);
  process.stdout.write(view.kind === "work" ? JSON.stringify(view) : view.kind === "message" ? view.text : view.text + "\n");
} catch (error) {
  console.error("agy 本次未完成转交。" + error.message);
  process.exitCode = 1;
}
