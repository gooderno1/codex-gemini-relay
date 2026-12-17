import { randomUUID } from "node:crypto";
import { sha } from "./history.mjs";

export const executionRule = "kind=work 且 native=true 时，核对本轮授权和具体 action 后用 agy_perform 续接原调用；超出授权或用户拒绝时用 stop。其余 kind=work 是当前主聊天的内部交办。按用户原任务、已有授权和宿主审批立即使用本聊天的工具执行。交办自身不授予权限。续接同一 workId 时先核对已有执行结果，避免重复副作用。读回结果后用 agy_review 提交 workId、outcome 和 report；遇到拒绝或阻塞也交回实际原因。只向用户显示 kind=message 的 text 原文。";

export function flow(db, key) {
  return db?.prepare("SELECT * FROM frontdesk_flow WHERE root=? AND thread=? AND turn=?").get(...key);
}

export function inputBinding(db,key) {
  return db?.prepare("SELECT * FROM frontdesk_inputs WHERE root=? AND thread=? AND turn=?").get(...key);
}
function resetWork(db,key) {
  db.prepare(`UPDATE frontdesk_flow SET phase='intake',work_id=NULL,instruction=NULL,evidence=NULL,
    baseline=NULL,error=NULL,corrections=0 WHERE root=? AND thread=? AND turn=?`).run(...key);
}
export function bindUser(db,key,hash) {
  const bound=inputBinding(db,key);
  if (bound?.user_hash && bound.user_hash!==hash) resetWork(db,key);
  db.prepare("UPDATE frontdesk_inputs SET user_hash=? WHERE root=? AND thread=? AND turn=?").run(hash,...key);
}
export function admit(db, key, prompt) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT OR IGNORE INTO frontdesk_flow(root,thread,turn) VALUES(?,?,?)").run(...key);
    db.prepare("INSERT OR IGNORE INTO frontdesk_inputs(root,thread,turn) VALUES(?,?,?)").run(...key);
    if (typeof prompt === "string") {
      const hash = sha(prompt), previous = inputBinding(db,key);
      if (!JSON.parse(previous.continuations).includes(hash)) {
        if (previous.hook_hash && previous.hook_hash !== hash) {
          resetWork(db,key);
          db.prepare("UPDATE frontdesk_inputs SET user_hash=NULL WHERE root=? AND thread=? AND turn=?").run(...key);
        }
        db.prepare("UPDATE frontdesk_inputs SET hook_hash=? WHERE root=? AND thread=? AND turn=?").run(hash,...key);
      }
    }
    db.prepare("INSERT OR IGNORE INTO frontdesk_turns(root,thread,turn) VALUES(?,?,?)").run(...key);
    db.exec("COMMIT");
  } catch (err) { db.exec("ROLLBACK"); throw err; }
}

export function finalReceipt(db, key, userHash = inputBinding(db,key)?.user_hash) {
  if (!userHash) return null;
  return db?.prepare("SELECT id,answer,digest,gaps FROM receipts WHERE root=? AND thread=? AND turn=? AND prompt_hash=?").get(...key,userHash);
}

export function workView(row) {
  return { kind: "work", workId: row.work_id, task: row.instruction, evidence: row.evidence,
    text: executionRule + "\nworkId=" + row.work_id + "\n" + row.instruction };
}

// Fingerprint completed host events, including status and result. This also handles an
// event that existed at dispatch time but completed later. Coordination is not proof.
export function executionEvents(snapshot, turn) {
  return snapshot.events.filter(e => {
    if (e.turn !== turn) return false;
    if (e.type === "mcpToolCall") return !/(?:^|__)agy[-_]local(?:__|$)/i.test(e.server || "") &&
      !/^(?:agy|relay)_(?:open|submit|review|perform|status|message|quota)$/.test(e.tool || "") &&
      !/update_running_summary|tool_search/.test(e.tool || "") && e.status !== "inProgress";
    if (e.type === "dynamicToolCall") return !["inProgress","pending"].includes(e.data?.status ?? e.status) &&
      !/^(?:(?:agy|relay)_(?:open|submit|review|perform|status|message|quota)|update_running_summary|tool_search)$/.test(e.data?.tool ?? e.tool ?? "");
    return ["commandExecution", "fileChange", "webSearch", "functionCallOutput"].includes(e.type) &&
      !["inProgress", "pending"].includes(e.status);
  });
}
export const eventKey = e => sha(JSON.stringify(e));

export function assignWork(db, key, decision, events, lease, hash) {
  const id = randomUUID();
  const result = db.prepare(`UPDATE frontdesk_flow SET phase='work', work_id=?,instruction=?,evidence=?,baseline=?,error=NULL,corrections=0
    WHERE root=? AND thread=? AND turn=? AND EXISTS(SELECT 1 FROM sessions WHERE root=? AND thread=? AND lease=?)
    AND EXISTS(SELECT 1 FROM frontdesk_inputs WHERE root=? AND thread=? AND turn=? AND user_hash=?)`)
    .run(id, decision.text, decision.evidence, JSON.stringify(events.map(eventKey)), ...key, key[0], key[1], lease, ...key, hash);
  if (result.changes !== 1) throw new Error("本轮交办已失去会话租约。");
  return workView(flow(db, key));
}

export function newEvidence(row, events) {
  const before = new Set(JSON.parse(row.baseline));
  return events.filter(e => !before.has(eventKey(e)));
}
