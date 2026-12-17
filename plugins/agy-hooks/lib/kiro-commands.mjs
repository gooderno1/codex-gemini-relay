import path from "node:path";
import { isOwnSkill, skillFile, userText } from "./invocation.mjs";

export const defaultKiroModel = "claude-sonnet-4.5";
export const validModel = id => typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(id);
export const relayRule = "本轮直接调用 relay_submit({})。收到 waiting 时用 relay_submit({waitId}) 等待原请求。仅在收到 work 后使用本聊天已获授权的工具，先查看已有结果，避免重复执行。native=true 时核对原授权、路径和具体动作后用 relay_perform 传回原 ticket、action 和 run 或 stop。其余工作用 relay_review 交回 workId、outcome 和脱敏 report。遇到拒绝立即报告 blocked，不能改由其他人执行。只逐字显示 message 的 text 一次。";
export function parseKiro(parts, agySkill = skillFile) {
  const source = userText(parts);
  if (source.trim() === "/kirooff") return {kind:"off"};
  for (const name of ["kiro","crew"]) {
    const own = file => isOwnSkill(file,path.resolve(path.dirname(agySkill),"..",name,"SKILL.md"),name);
    const match = new RegExp("^(/"+name+"|\\{/"+name+"\\})(?=$|\\s)(?:\\r?\\n【"+name+"】)?","u").exec(source);
    const mention = new RegExp("^\\[\\$(?:agy:)?"+name+"\\]\\(([^\\r\\n]+?[/\\\\]SKILL\\.md)\\)(?=$|\\s)","iu").exec(source);
    const prefix = match || (mention && own(mention[1]) && mention);
    if (!prefix && !parts.some(p=>p.type==="skill" && own(p.path))) continue;
    const text = source.slice(prefix?.[0].length ?? 0).trim();
    const [,command="",rest=""] = /^(\S+)?(?:\s+([\s\S]*))?$/.exec(text);
    const action = command.toLowerCase();
    if (name==="crew") {
      if (action==="run" && rest) return {kind:"crew",action,task:rest};
      if ((action==="status" && !rest) || (["status","cancel"].includes(action) && /^crew-[a-f0-9]{16}$/.test(rest)))
        return {kind:"crew",action,jobId:rest || undefined};
      return {kind:"help",task:"使用 /crew run 任务、/crew status [作业号] 或 /crew cancel 作业号。"};
    }
    if (!text) return {kind:"open"};
    if (["off","status","resume"].includes(action) && !rest) return {kind:action};
    if (action==="model" && validModel(rest)) return {kind:"model",model:rest};
    if (["once","review","full"].includes(action) && rest) return {kind:action,task:rest};
    if (["off","status","model","once","review","full","resume"].includes(action))
      return {kind:"help",task:"使用 /kiro、/kiro off、/kiro status、/kiro model 模型名，或给 once、review、full 补上任务。"};
    return {kind:"select",task:text};
  }
  return null;
}
