import { sha } from "./history.mjs";

// Leave room in the CLI's 24 MiB request for media from its own tools.
const imageBudget = 16 * 1024 * 1024;
// taskSnapshot encodes canonical base64, so this gives the decoded size.
const imageBytes = block => Buffer.byteLength(block.data, "base64");

// Each reference is resolved only inside the current, root-checked snapshot.
export function replayIndex(snapshot) {
  const chunks = new Map(), manifest = [];
  for (const event of snapshot.events) {
    const json = JSON.stringify(event), refs = [];
    for (let offset = 0; offset < json.length;) {
      let end = Math.min(offset + 24000, json.length);
      if (end < json.length && /[\uD800-\uDBFF]/u.test(json[end - 1])) end--;
      const text = json.slice(offset, end), ref = sha(text);
      chunks.set(ref, text);
      refs.push(ref);
      offset = end;
    }
    manifest.push({ turn: event.turn, type: event.type, refs,
      preview: String(event.text ?? event.content?.[0]?.text ?? event.command ?? "").slice(0, 120) });
  }
  const images = new Map(snapshot.blocks.map(block => [sha(Buffer.from(block.data, "base64")), block]));
  return { manifest, chunks, images };
}

export async function askWithHistory(agy, prompt, snapshot, stillActive, {recovering = false, resumed = false} = {}) {
  const json = JSON.stringify(snapshot.events);
  const short = Buffer.byteLength(json) <= 192 * 1024;
  const hasHistoryImages = resumed && snapshot.events.some(e => e.type === "userMessage" &&
    e.turn !== snapshot.turnIds?.at(-1) && e.content?.some(part => part.sha256));
  const inline = !snapshot.blocks.length || (!recovering && !hasHistoryImages &&
    snapshot.blocks.reduce((sum, block) => sum + imageBytes(block), 0) <= imageBudget);
  if (short && inline)
    return agy.ask([{type:"text", text:prompt+"\n当前聊天记录\n"+json}, ...snapshot.blocks]);
  const { manifest, chunks, images } = replayIndex(snapshot);
  const catalog = new Map();
  // The catalog itself is paged so a long chat cannot create another oversized prompt.
  for (let i = 0; i < manifest.length; i += 48)
    catalog.set("page-"+(i/48+1), JSON.stringify(manifest.slice(i,i+48)));
  if (images.size) prompt += '\n图片只按需传输。用 {"agy_read":["图片的 sha256"]} 读取必要的原图，每次最多四项，本轮累计限 16 MiB。未读取的图片不能作为核验依据。';
  const history = short ? "\n当前聊天记录\n"+json : "\n本聊天原始记录按时间排序，共 "+catalog.size+
    " 页。早期要求和工具结果可按需核查。只输出 JSON 对象 {\"agy_read\":[\"page-1\"]} 获取目录页，或使用其中的 refs、图片 sha256 获取原文。每次最多四项。需要时继续读取，查实后直接回复用户。\n最新目录\n"+
    JSON.stringify(manifest.slice(-10));
  let blocks = [{type:"text",text:prompt+history}];
  let remaining = imageBudget;
  const handled = new Set();
  while (stillActive()) {
    const answer = await agy.ask(blocks);
    let request;
    try { request = JSON.parse(answer); } catch { return answer; }
    if (!Array.isArray(request?.agy_read)) return answer;
    const refs = [...new Set(request.agy_read)];
    if (!refs.length || refs.length > 4)
      throw new Error("agy 每次需要指定一至四项聊天资料。");
    if (refs.every(ref => handled.has(ref)))
      throw new Error("agy 重复请求已处理的聊天资料，已停止重复传输。");
    blocks = refs.flatMap(ref => {
      if (handled.has(ref)) return {type:"text",text:ref+" 已处理，不重复发送。"};
      handled.add(ref);
      if (images.has(ref)) {
        const image = images.get(ref), bytes = imageBytes(image);
        if (bytes > remaining) {
          const gap = "历史图片 "+ref+" 超出本轮 16 MiB 传输上限，未传输。";
          snapshot.gaps?.push(gap);
          return {type:"text",text:gap+"请在回复中注明尚未核验的部分。"};
        }
        remaining -= bytes;
        return [{type:"text",text:"图片 "+ref}, image];
      }
      const text = catalog.get(ref) ?? chunks.get(ref);
      if (text == null) throw new Error("agy 请求了当前聊天以外的资料。");
      return {type:"text", text:ref+"\n"+text};
    });
  }
  throw new Error("当前任务的 agy 会话已被其他请求接管。");
}
