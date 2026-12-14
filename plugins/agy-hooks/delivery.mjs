import { sha } from "./lib/history.mjs";

// Compare the two representations without modifying either stored or relayed text.
const lf = value => String(value ?? "").replaceAll("\r\n", "\n");

function withoutMemorySuffix(text) {
  const marker = "<oai-mem-citation>";
  const start = text.lastIndexOf(marker);
  if (start <= 0 || text[start - 1] !== "\n") return text;
  const suffix = text.slice(start);
  const complete = /^<oai-mem-citation>\n<citation_entries>\n[^<>]+\n<\/citation_entries>\n<rollout_ids>\n[\da-fA-F\n-]*<\/rollout_ids>\n<\/oai-mem-citation>\n?$/u;
  return complete.test(suffix) ? text.slice(0, start) : text;
}

// Allow only spacing around prose headings and bold list introductions.
// Preserve whitespace in code, tables, nested blocks and ordinary paragraphs.
function proseSpacing(text) {
  if (/`{3}|~{3}|^\s*</mu.test(text)) return text;
  return text.replace(/^(#{1,6} [^\n]+)\n\n(?=[^\s|>])/gmu, "$1\n")
    .replace(/^(\*\*[^\n]+\*\*(?:（[^\n]*）)?[：:]?)\n\n(?=\d+\. )/gmu, "$1\n");
}

export function checkDelivery(answer, lastMessage) {
  const expected = lf(answer), last = lf(lastMessage);
  if (!last.trim()) return "unknown";
  if (expected === last) return "exact";
  const body = withoutMemorySuffix(expected);
  if (last === body) return "visible";
  if (proseSpacing(body) === proseSpacing(last)) return "format";
  return "different";
}

function warning() {
  return {systemMessage:"本轮回复与 agy 原文有差异，请核对本轮 agy 工具回执。为避免重复，已停止自动重发。"};
}


export const uncertain = () => ({systemMessage:"暂不能确认 agy 回执是否已经显示。请核对本轮工具回执，未自动重发。"});

// Stop runs after publication. A continuation adds another message, it cannot
// replace the old one. Only a confirmed missing output can request a cached copy.
export async function deliveryDecision(input, answer, binding, readTurn) {
  const state = checkDelivery(answer,input.last_assistant_message);
  if (state === "different") return warning();
  if (state !== "unknown") return {};
  let current;
  try { current = await readTurn(input.cwd,input.session_id,input.turn_id); }
  catch { return uncertain(); }
  if (current?.id !== input.turn_id || !Array.isArray(current.items) ||
      (current.itemsView && current.itemsView !== "full")) return uncertain();
  const index = current.items.findLastIndex(i=>i.type==="userMessage");
  const user = current.items[index];
  if (!user || sha(JSON.stringify([user.id,user.content])) !== binding?.user_hash) return uncertain();
  const after = current.items.slice(index+1);
  const visible = after.findLast(i=>i.type==="agentMessage" && i.phase==="final_answer" && i.text?.trim());
  if (visible) return checkDelivery(answer,visible.text)==="different" ? warning() : {};
  if (input.stop_hook_active || after.some(i=>i.type==="agentMessage" && !i.phase && i.text?.trim())) return uncertain();
  const returned = after.some(i=>i.type==="mcpToolCall" && i.server==="agy-local" &&
    ["agy_submit","agy_review","agy_perform"].includes(i.tool) && i.status==="completed" &&
    i.result?.structuredContent?.kind==="message" && i.result.structuredContent.text===answer);
  return returned ? null : uncertain();
}
