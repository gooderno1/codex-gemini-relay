import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

// A native tool can ask its own client for permission even in a full-access
// chat. Expose that exact pending action to the calling host; never infer a
// one-time authorization from the words "full access" or a previous decision.
const tasks = new Map();
const wait = () => Promise.withResolvers();
const waiting = new Map();
// A returned work item may still own an active CLI and an unanswered approval.
export function hasLiveNativeCalls() { return tasks.size > 0 || waiting.size > 0; }
// A transport request may finish before the worker does. Its token only reads that call's result.
function responseChannel(meta, sliceMs, task) {
  const id = randomUUID(), readers = new Set();
  let settled = false, failed = false, value, retention;
  function forget() {
    clearTimeout(retention);
    waiting.delete(id);
  }
  function finish(result, error) {
    if (settled) return;
    settled = true; value = result; failed = error;
    for (const read of readers) read();
    if (waiting.has(id)) retention = setTimeout(forget, 900_000).unref();
  }
  function read() {
    return new Promise((resolve,reject) => {
      const deliver = () => {
        clearTimeout(timer);
        readers.delete(deliver);
        forget();
        if (failed) reject(value); else resolve(value);
      };
      const timer = setTimeout(() => {
        readers.delete(deliver);
        task.waits++;
        waiting.set(id, {meta, read, task});
        resolve({kind:"waiting",waitId:id,text:(task.relay ? "原任务仍在运行。立即调用 relay_submit" : "原 agy 任务仍在运行。立即调用 agy_submit")+"({waitId:\""+id+"\"}) 接回同一次调用，保持等待。"});
      }, sliceMs);
      if (settled) deliver(); else readers.add(deliver);
    });
  }
  return {read, resolve:value=>finish(value,false), reject:error=>finish(error,true)};
}
export function waitNative(meta, id, observe = () => {}) {
  const item = waiting.get(id);
  if (!item || item.meta.threadId !== meta?.threadId || item.meta.turnId !== meta.turnId)
    throw new Error("没有与当前聊天回合匹配的等待记录。请核对此前的回执和执行结果。");
  observe(item.task);
  return item.read();
}
export function cancelAllNative() { for (const task of tasks.values()) task.cancel(); }
export function nativeTask(meta) { return tasks.get(meta.threadId); }
export function beginNative(meta, start, {sliceMs = 60_000, observe = () => {},relay=false} = {}) {
  const controller = new AbortController();
  const channel = () => responseChannel(meta, sliceMs, task);
  const task = { relay,turn: meta.turnId, waits:0, channel, done: wait(), cancel() {
    task.stopped = true;
    task.pending?.answer.resolve(false);
    controller.abort();
  } };
  task.next = channel();
  tasks.set(meta.threadId, task);
  observe(task);
  const first = task.next.read();
  async function dispatch(request, check, turn) {
    const call = request.toolCall;
    const deny = request.options.find(o => o.kind === "reject_once")?.optionId;
    const once = request.options.find(o => o.kind === "allow_once");
    if (task.stopped || !once || !["read","edit","execute"].includes(call.kind) || !call.rawInput ||
        call.rawInput.RequestUnsandboxedExecution || call.rawInput.RunAsAdmin || !await check()) return deny;
    task.turn = turn;
    const ticket = randomUUID(), answer = wait();
    const action = { kind:call.kind, input:call.rawInput, locations:call.locations || [] };
    task.pending = { ticket, action, answer, check };
    // agy_perform takes "ticket". Preserve workId for existing clients.
    task.view = { kind:"work", ticket, workId:ticket, action, native:true,
      text:"这是 agy 本人已停在执行前的一次原生工具调用。仅当完整 action 属于本轮已有授权时，调用 agy_perform 原样传 ticket、action 和 decision=run；否则传 decision=stop。不要自己执行这个动作。若宿主拒绝则停止，不改用其他入口。ticket="+ticket+"\n"+JSON.stringify(action) };
    if (request.provider==="kiro") {
      task.view.provider="kiro";
      task.view.text="Kiro 请求一次受控文件操作。仅按本轮用户授权用 relay_perform 传回原 ticket、action 和 run 或 stop，不能自行执行。ticket="+ticket+"\n"+JSON.stringify(action);
    }
    task.next.resolve(task.view);
    const timer = setTimeout(() => answer.resolve(false), 60000);
    try {
      if (await answer.promise && await check(ticket)) return once.optionId;
      task.stopped = true;
      return deny;
    }
    finally { clearTimeout(timer); task.pending = null; task.view = null; }
  }
  let queue = Promise.resolve();
  Promise.resolve().then(() => start((...args) => {
    const result = queue.then(() => dispatch(...args));
    queue = result.catch(() => {});
    return result;
  }, controller.signal,()=>task.waits)).then(result => task.next.resolve(result), error => task.next.reject(error))
    .finally(() => { if (tasks.get(meta.threadId) === task) tasks.delete(meta.threadId); task.done.resolve(); });
  return first;
}
export async function performNative(meta, args, observe = () => {}) {
  const task = nativeTask(meta), pending = task?.pending;
  if (!pending || (meta.turnId && task.turn !== meta.turnId) || pending.ticket !== args.ticket ||
      !isDeepStrictEqual(args.action, pending.action) || !["run","stop"].includes(args.decision))
    throw new Error("当前聊天没有与该操作完全匹配的待执行调用。调用 agy_submit 读取本轮状态；不要重发或替代执行该操作。");
  observe(task);
  const next = task.channel();
  task.next = next;
  task.pending = null;
  task.view = null;
  pending.answer.resolve(args.decision === "run");
  return next.read();
}
