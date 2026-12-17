import path from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

export const skillFile = fileURLToPath(
  new URL("../skills/agy/SKILL.md", import.meta.url),
);
export const modeText = (active, fullExecution = false) => active
  ? "agy 已开启，" + (fullExecution ? "本聊天由 agy 全量执行。" : "任务由 Codex 在本聊天执行，agy 验收并回复。") + "发送 /agyoff 可退出。"
  : "本聊天由 Codex 处理。发送 /agy 可开启 agy 模式。";
export function userText(parts) {
  return parts.filter(p => p.type === "text").map(p => p.text).join("\n");
}

export function isOwnSkill(value, pluginSkill, name="agy") {
  try {
    const filename = value.startsWith("file://") ? fileURLToPath(value) : value;
    if (!path.isAbsolute(filename)) return false;
    const normalize = (f) =>
      process.platform === "win32"
        ? path.toNamespacedPath(path.normalize(f)).toLowerCase()
        : path.normalize(f);
    return [pluginSkill, path.join(homedir(), ".agents/skills", name, "SKILL.md")]
      .some(known => normalize(filename) === normalize(known));
  } catch {
    return false;
  }
}

// A reference to the skill in normal prose is not a request to run it.
export function requestedTask(parts, pluginSkill = skillFile) {
  const text = userText(parts);
  if (text.trim() === "/agyoff") return "off";
  // The desktop expands the selected prompt and its argument on separate lines.
  const selected = /^\/agy\r?\n(?:【agy】|打开任务页(?=$|\s))/u.exec(text);
  if (selected) return text.slice(selected[0].length).trimStart();
  const prefix = /^(?:\/agy|\{\/agy\})(?=$|\s)/u.exec(text);
  if (prefix) return text.slice(prefix[0].length).trimStart();
  const mention =
    /^\[\$(?:agy:)?agy\]\(([^\r\n]+?\/SKILL\.md|[^\r\n]+?\\SKILL\.md)\)(?=$|\s)/iu.exec(
      text,
    );
  if (mention && isOwnSkill(mention[1], pluginSkill))
    return text.slice(mention[0].length).trimStart();
  if (parts.some((p) => p.type === "skill" && isOwnSkill(p.path, pluginSkill))) return text;
  return null;
}
