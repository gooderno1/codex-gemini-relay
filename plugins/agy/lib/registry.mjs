import { ensureKiro, disableKiro } from "./kiro-state.mjs";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";

const dataFolder = () =>
  process.env.CODEX_AGY_DATA ||
  (process.platform === "win32"
    ? path.join(homedir(), "AppData/Local/codex-agy")
    : path.join(homedir(), ".local/state/codex-agy"));
export function readModeRegistry() {
  const file = path.join(dataFolder(), "state.sqlite");
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file,{readOnly:true});
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}
export function registry(create = false) {
  const folder = dataFolder(),
    file = path.join(folder, "state.sqlite");
  if (!create && !existsSync(file)) return null;
  if (create) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS roots(root TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS sessions(root TEXT NOT NULL, thread TEXT NOT NULL, agy TEXT, lease TEXT, until_ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(root, thread)); CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, root TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL, prompt_hash TEXT NOT NULL, answer TEXT NOT NULL, digest TEXT NOT NULL, gaps TEXT NOT NULL, UNIQUE(root,thread,turn,prompt_hash));",
  );
  db.exec(`CREATE TABLE IF NOT EXISTS frontdesk_modes (
    root TEXT NOT NULL, thread TEXT NOT NULL, active INTEGER NOT NULL, control_turn TEXT NOT NULL,
    PRIMARY KEY(root,thread)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS frontdesk_turns (
    root TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL, PRIMARY KEY(root, thread, turn)
  )`);
  db.exec("CREATE TABLE IF NOT EXISTS frontdesk_sessions_v1 (agy TEXT PRIMARY KEY)");
  db.exec("CREATE TABLE IF NOT EXISTS native_frontdesk_sessions (agy TEXT PRIMARY KEY)");
  // Earlier development builds also indexed native sessions as relay sessions.
  db.exec("DELETE FROM frontdesk_sessions_v1 WHERE agy IN (SELECT agy FROM native_frontdesk_sessions)");
  db.exec(`CREATE TABLE IF NOT EXISTS native_attempts (
    root TEXT, thread TEXT, turn TEXT, user_hash TEXT, work TEXT, events TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY(root,thread,turn,user_hash,work))`);
  db.exec(`CREATE TABLE IF NOT EXISTS frontdesk_flow (
    root TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL,
    phase TEXT NOT NULL DEFAULT 'intake', work_id TEXT, instruction TEXT, evidence TEXT,
    baseline TEXT, error TEXT, corrections INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(root,thread,turn)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS frontdesk_inputs (
    root TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL, hook_hash TEXT, user_hash TEXT,
    continuations TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(root,thread,turn)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS frontdesk_switches (
    root TEXT NOT NULL, thread TEXT NOT NULL, control_turn TEXT NOT NULL, active INTEGER NOT NULL, changed_ms INTEGER NOT NULL,
    full_execution INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(root,thread,control_turn)
  ); CREATE INDEX IF NOT EXISTS frontdesk_switch_time ON frontdesk_switches(root,thread,changed_ms)`);
  const hasExecutionMode = db.prepare("SELECT 1 FROM pragma_table_info('frontdesk_switches') WHERE name='full_execution'");
  if (!hasExecutionMode.get()) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!hasExecutionMode.get()) db.exec("ALTER TABLE frontdesk_switches ADD COLUMN full_execution INTEGER NOT NULL DEFAULT 0");
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  ensureKiro(db);
  return db;
}
function modeOf(row) {
  return {active:row?.active === 1, turn:row?.control_turn ?? null,
    fullExecution:row?.active === 1 && row?.full_execution === 1};
}
export function frontdeskMode(db, root, thread) {
  const row = db?.prepare("SELECT active,control_turn FROM frontdesk_modes WHERE root=? AND thread=?").get(root, thread);
  // Old registries can be opened by the read-only card before their first write.
  if (!row?.active || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='frontdesk_switches'").get()) return modeOf(row);
  const selected = db.prepare("SELECT * FROM frontdesk_switches WHERE root=? AND thread=? AND control_turn=?")
    .get(root,thread,row.control_turn);
  return modeOf({...row,full_execution:selected?.active === 1 ? selected.full_execution : 0});
}
export function changeFrontdesk(db, root, thread, active, turn, previous, fullExecution = false, draft = null) {
  if (fullExecution && !active) throw new Error("agy 全量执行需要开启本聊天接待。");
  db.exec("BEGIN IMMEDIATE");
  try {
    // A draft may only initialize a previously unconfigured chat. Consume
    // its exact revision atomically, preserving the time of the original click.
    if (draft) {
      const claimed = db.prepare(`DELETE FROM frontdesk_drafts WHERE client=? AND control=?
        AND active=1 AND (root=? OR root='') AND full_execution=?`)
        .run(draft.client,draft.control,root,Number(fullExecution));
      if (!claimed.changes || frontdeskMode(db,root,thread).turn) {
        db.exec("ROLLBACK");
        return frontdeskMode(db,root,thread);
      }
    }
    const { changes } = db.prepare(`INSERT INTO frontdesk_modes(root,thread,active,control_turn) VALUES(?,?,?,?)
    ON CONFLICT(root,thread) DO UPDATE SET active=excluded.active,control_turn=excluded.control_turn
    WHERE frontdesk_modes.control_turn=? OR
      (frontdesk_modes.control_turn=excluded.control_turn AND frontdesk_modes.active=excluded.active)`)
    .run(root, thread, Number(active), turn, previous.turn);
    if (!changes) throw new Error("当前聊天的 agy 模式已经改变，请重试。");
    const record = db.prepare("INSERT OR IGNORE INTO frontdesk_switches(root,thread,control_turn,active,changed_ms,full_execution) VALUES(?,?,?,?,?,?)");
    if (previous.turn) record.run(root,thread,previous.turn,Number(previous.active),0,Number(!!previous.fullExecution));
    record.run(root,thread,turn,Number(active),draft?.changed_ms ?? Date.now(),Number(fullExecution));
    if (active) disableKiro(db,root,thread);
    const saved = frontdeskMode(db,root,thread);
    if (saved.fullExecution !== fullExecution) throw new Error("当前聊天的执行模式已经改变，请重试。");
    db.exec("COMMIT");
    // Wake the native card without polling the entire WAL on every tool call.
    if (process.platform === "win32") {
      try {
        const file = db.location?.();
        if (file) writeFileSync(path.join(path.dirname(file),"mode-changed"),"");
      } catch { /* timed refresh */ }
    }
    return saved;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
export function modeAt(db,root,thread,ms) {
  const history = db.prepare("SELECT * FROM frontdesk_switches WHERE root=? AND thread=? AND changed_ms<=? ORDER BY changed_ms DESC,rowid DESC LIMIT 1").get(root,thread,ms);
  if (history) return modeOf(history);
  if (db.prepare("SELECT 1 FROM frontdesk_switches WHERE root=? AND thread=? LIMIT 1").get(root,thread)) return modeOf(null);
  return frontdeskMode(db,root,thread);
}
export function selectedAt(db,root,thread,ms) {
  return modeAt(db,root,thread,ms).active;
}
export function admitted(db, root, thread, turn) {
  return Boolean(turn && db?.prepare("SELECT 1 FROM frontdesk_turns WHERE root=? AND thread=? AND turn=?")
    .get(root, thread, turn));
}
const leaseMs = 15 * 60_000;
export function renewLease(db, root, thread, lease) {
  const now = Date.now();
  return db.prepare("UPDATE sessions SET until_ms=? WHERE root=? AND thread=? AND lease=? AND until_ms>?")
    .run(now + leaseMs,root,thread,lease,now).changes === 1;
}
export function claim(db, root, thread, turn) {
  const lease = randomUUID(),
    now = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (turn) {
      if (!frontdeskMode(db, root, thread).active && !admitted(db, root, thread, turn)) {
        db.exec("ROLLBACK");
        return null;
      }
      db.prepare("INSERT OR IGNORE INTO frontdesk_turns VALUES(?,?,?)").run(root, thread, turn);
    }
    db.prepare("INSERT OR IGNORE INTO sessions(root,thread) VALUES(?,?)").run(
      root,
      thread,
    );
    const { changes } = db
      .prepare(
        "UPDATE sessions SET lease=?,until_ms=? WHERE root=? AND thread=? AND until_ms<?",
      )
      .run(lease, now + leaseMs, root, thread, now);
    if (!changes)
      throw new Error("This chat already has an active Antigravity turn");
    const row = db
      .prepare("SELECT s.agy FROM sessions s WHERE s.root=? AND s.thread=? AND (s.agy IN (SELECT agy FROM frontdesk_sessions_v1) OR s.agy IN (SELECT agy FROM native_frontdesk_sessions))")
      .get(root, thread);
    db.exec("COMMIT");
    return { id: row?.agy, lease };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
// A resumed native session retains the tool list it had when created.
export function bindFrontdeskSession(db, root, thread, lease, id, native = false) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = db.prepare("UPDATE sessions SET agy=? WHERE root=? AND thread=? AND lease=?")
      .run(id, root, thread, lease);
    if (!result.changes) throw new Error("Lost chat lease");
    if (native) db.prepare("INSERT OR IGNORE INTO native_frontdesk_sessions(agy) VALUES(?)").run(id);
    else db.prepare("INSERT OR IGNORE INTO frontdesk_sessions_v1(agy) VALUES(?)").run(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function saveReply(db, args) {
  const { root, thread, turn, hash, answer, digest, gaps, lease } = args;
  const id = randomBytes(24).toString("hex");
  db.exec("BEGIN IMMEDIATE");
  try {
    const input = db.prepare("SELECT user_hash FROM frontdesk_inputs WHERE root=? AND thread=? AND turn=?").get(root,thread,turn);
    if (input && input.user_hash !== hash) throw new Error("用户要求已更新。");
    const r = db
    .prepare(
      "INSERT INTO receipts SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sessions WHERE root=? AND thread=? AND lease=?)",
    )
    .run(
      id,
      root,
      thread,
      turn,
      hash,
      answer,
      digest,
      JSON.stringify(gaps),
      root,
      thread,
      lease,
    );
    if (r.changes !== 1) throw new Error("Lost chat lease");
    db.prepare("UPDATE frontdesk_flow SET phase='final',corrections=0 WHERE root=? AND thread=? AND turn=?").run(root,thread,turn);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return id;
}
