import { version } from "./version.mjs";
import { rootKey, sha } from "./history.mjs";
import { openCodex } from "./process.mjs";
import { readModeRegistry } from "./registry.mjs";
import { kiroTurn } from "./kiro-state.mjs";

// Keep support data separate from the original reply and from the tool log.
// Persist only numbers and fixed enums. Never copy native errors into diagnostics.
const stages = {start:"准备", intake:"接待", full:"全量执行", self:"亲自执行", review:"验收", batch:"图片核验", repair:"格式修复", assignment:"指派核对"};
const reasons = {ok:"已取得答复", media:"媒体超限", executor:"执行器异常", protocol:"回执格式异常",
  assignment:"本轮指派依据不匹配", handoff:"未确认交给 Codex 的步骤", mode:"当前模式或阶段不允许切换执行者",
  disconnect:"连接中断", denied:"操作已拒绝", interrupted:"任务中断", batch:"图片核验未完成",
  incomplete:"答复不完整", service:"本地服务异常", recovered:"媒体超限已恢复", unknown:"未知"};
const evidence = {none:"未发现操作记录", read:"发现读取记录", possible:"操作可能已生效", written:"写入工具报告完成"};
const counters = ["requests","repairs","recoveries","batches","cacheReads","waits"];
function parseStats(row) {
  try {
    const data=JSON.parse(row?.stats);
    if (data && typeof data==="object" && !Array.isArray(data)) return data;
  } catch { /* A damaged support record must not make the reply unreadable. */ }
  return null;
}
export function receiptStats(db,key,hash) {
  db.exec("CREATE TABLE IF NOT EXISTS receipt_stats(root TEXT,thread TEXT,turn TEXT,prompt_hash TEXT,stats TEXT NOT NULL,PRIMARY KEY(root,thread,turn,prompt_hash))");
  const args=[...key,hash];
  const read=db.prepare("SELECT stats FROM receipt_stats WHERE root=? AND thread=? AND turn=? AND prompt_hash=?");
  const prior=read.get(...args);
  const data=parseStats(prior) ?? {version,stage:"start",reason:"unknown",effects:"none",
    requests:0,repairs:0,recoveries:0,batches:0,cacheReads:0,waits:0};
  const store=db.prepare("INSERT OR REPLACE INTO receipt_stats VALUES(?,?,?,?,?)");
  return {data, save(){store.run(...args,JSON.stringify(data));}};
}
export function describeFailure(e) {
  return ({AGY_MEDIA_LIMIT:"media", AGY_EXECUTOR_ERROR:"executor", AGY_PROMPT_DISCONNECTED:"disconnect",
    AGY_ASSIGNMENT:"assignment", AGY_HANDOFF:"handoff", AGY_MODE:"mode",
    AGY_BATCH_FAILED:"batch", AGY_FORMAT:"protocol", AGY_INTERRUPTED:"interrupted"})[e.code] ??
    (e.message?.startsWith("Incomplete Antigravity turn:") ? "incomplete" : "service");
}
function diagnostics(db,row) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='receipt_stats'").get()) return null;
  const match=db.prepare("SELECT stats FROM receipt_stats WHERE root=? AND thread=? AND turn=? AND prompt_hash=?")
    .get(row.root,row.thread,row.turn,row.prompt_hash);
  if (!match) return null;
  const data=parseStats(match);
  if (!data) return null;
  const label=(choices,value)=>Object.hasOwn(choices,value) ? choices[value] : "未知";
  return {version:/^\d+\.\d+\.\d+$/.test(data.version) ? data.version : null,readerVersion:version,
    stage:label(stages,data.stage),reason:label(reasons,data.reason),effects:label(evidence,data.effects),
    ...Object.fromEntries(counters.map(k=>[k,Number.isSafeInteger(data[k]) && data[k]>=0 ? data[k] : 0]))};
}
export function effectOf(events, native) {
  const tools = native.flatMap(r=>JSON.parse(r.events));
  if (tools.some(t=>(t.kind==="edit" || t.operation==="write") && ["completed","written","ok"].includes(t.status))
     || events.some(e=>e.type==="fileChange" && e.status==="completed")) return "written";
  if (events.length || tools.some(t=>t.decision==="allow_once" || (t.kind || t.operation) !== "read")) return "possible";
  return tools.length ? "read" : "none";
}

// A reverted thread may keep its ID but no longer contain the old turn.
// Match the actual input still visible in the host, including its attachments.
export async function lookupReceipt(cwd,meta,id,connect=openCodex) {
  const thread=meta?.threadId;
  if (!thread || (id!==undefined && !/^[a-f0-9]{48}$/.test(id))) return null;
  const db=readModeRegistry();
  if (!db) return null;
  let host;
  try {
    const root=await rootKey(cwd);
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='frontdesk_inputs'").get()) return null;
    const match=db.prepare("SELECT r.*,i.continuations FROM receipts r JOIN frontdesk_inputs i USING(root,thread,turn) JOIN frontdesk_flow f USING(root,thread,turn) WHERE r.root=? AND r.thread=? AND r.turn=? AND i.user_hash=r.prompt_hash AND f.phase='final'");
    if (!db.prepare("SELECT 1 FROM receipts WHERE root=? AND thread=? LIMIT 1").get(root,thread)) return null;
    host=await connect(cwd);
    const info=(await host.request("thread/read",{threadId:thread})).thread;
    if (info.id!==thread || await rootKey(info.cwd)!==root) return null;
    const seen=new Set();
    let cursor=null;
    do {
      const page=await host.request("thread/turns/list",{threadId:thread,cursor,limit:10,sortDirection:"desc",itemsView:"full"});
      for (const turn of page.data) {
        const row=match.get(root,thread,turn.id);
        if (!row || (id && row.id!==id) || (turn.itemsView && turn.itemsView!=="full")) continue;
        const ignore=JSON.parse(row.continuations);
        const user=turn.items.findLast(i=>i.type==="userMessage" && !ignore.includes(sha(i.content.filter(p=>p.type==="text").map(p=>p.text).join("\n"))));
        if (user && sha(JSON.stringify([user.id,user.content]))===row.prompt_hash) {
          if (!id) return row.id;
          const key=[root,thread,turn.id],route=kiroTurn(db,key);
          if (!route) return {row,diagnostic:diagnostics(db,row)};
          const provider=route.kind==="crew" ? "crew":"kiro";
          if (!route.calls) return {row,provider};
          const stages=db.prepare(`SELECT c.n,c.stage,c.done,SUM(k.credits) AS credits FROM kiro_calls c
            LEFT JOIN kiro_cost k USING(root,thread,turn,n) WHERE c.root=? AND c.thread=? AND c.turn=?
            GROUP BY c.n ORDER BY c.n`).all(...key);
          const sum=db.prepare("SELECT SUM(credits) AS amount FROM kiro_cost WHERE root=? AND thread=? AND account=?")
            .get(root,thread,route.account);
          const amounts=stages.filter(s=>Number.isFinite(s.credits));
          const usage={model:route.model,stages,credits:sum.amount,turnCredits:amounts.length ?
            amounts.reduce((s,e)=>s+e.credits,0) : null,incomplete:!!route.incomplete || amounts.length!==stages.length};
          return {row,provider,usage,diagnostic:{readerVersion:version,requests:route.calls,
            repairs:stages.filter(s=>s.stage==="format").length,stage:route.full ? "受控执行" :
              route.kind==="review" ? "独立评审" : stages.some(s=>s.stage==="review") ? "验收" : "接待"}};
        }
      }
      cursor=page.nextCursor;
      if (seen.has(cursor)) break;
      seen.add(cursor);
    } while(cursor);
    return null;
  } finally {db.close(); await host?.close();}
}
