import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { defaultKiroModel, validModel } from "./kiro-commands.mjs";

const exists = (db,name) => db?.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
export function ensureKiro(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS kiro_modes (
    root TEXT, thread TEXT, revision TEXT, active INTEGER, full_execution INTEGER, model TEXT, account TEXT, changed_ms INTEGER,
    PRIMARY KEY(root,thread,revision));
    CREATE INDEX IF NOT EXISTS kiro_mode_time ON kiro_modes(root,thread,changed_ms);
    CREATE TABLE IF NOT EXISTS kiro_drafts (control TEXT PRIMARY KEY, model TEXT, account TEXT);
    CREATE TABLE IF NOT EXISTS kiro_turns (
      root TEXT,thread TEXT,turn TEXT,kind TEXT,model TEXT,full INTEGER,scope TEXT,account TEXT,sid TEXT,
      calls INTEGER DEFAULT 0,stage TEXT, pending INTEGER DEFAULT 0, incomplete INTEGER DEFAULT 0, updated INTEGER,
      PRIMARY KEY(root,thread,turn));
    CREATE TABLE IF NOT EXISTS kiro_calls (
      root TEXT,thread TEXT,turn TEXT,n INTEGER,stage TEXT,stamp INTEGER,done INTEGER DEFAULT 0,
      PRIMARY KEY(root,thread,turn,n));
    CREATE TABLE IF NOT EXISTS kiro_authority (
      root TEXT,thread TEXT,turn TEXT,revision TEXT,agy_turn TEXT,policy TEXT,
      PRIMARY KEY(root,thread,turn));
    CREATE TABLE IF NOT EXISTS kiro_checks (
      root TEXT,thread TEXT,turn TEXT,work TEXT,account TEXT,model TEXT,proof TEXT,used INTEGER DEFAULT 0,
      PRIMARY KEY(root,thread,turn,work));
    CREATE TABLE IF NOT EXISTS kiro_cost (
      account TEXT,sid TEXT,native TEXT,detail INTEGER,root TEXT,thread TEXT,turn TEXT,n INTEGER,credits REAL,stamp INTEGER,
      PRIMARY KEY(account,sid,native,detail));`);
}
export function kiroMode(db,root,thread,ms=Number.MAX_SAFE_INTEGER) {
  const row=exists(db,"kiro_modes") && db.prepare(`SELECT * FROM kiro_modes WHERE root=? AND thread=? AND changed_ms<=?
    ORDER BY changed_ms DESC,rowid DESC LIMIT 1`).get(root,thread,ms);
  return {active:!!row?.active,fullExecution:!!row?.active && !!row.full_execution,
    revision:row?.revision ?? null, model:row?.model ?? defaultKiroModel,...(row?.account ? {accountKey:row.account}:{})};
}
function saveMode(db,root,thread,active,full,model,account,ms) {
  db.prepare("INSERT INTO kiro_modes VALUES(?,?,?,?,?,?,?,?)")
    .run(root,thread,randomUUID(),Number(active),Number(active && full),model,account || null,ms);
}
// Called inside either provider's switch transaction. Old clients only see agy off.
export function disableKiro(db,root,thread) {
  const mode=kiroMode(db,root,thread);
  if (mode.active) saveMode(db,root,thread,false,false,mode.model,null,Date.now());
}
export function changeKiro(db,root,thread,options) {
  const {expectedRevision,expectedAgyTurn,draft}=options;
  db.exec("BEGIN IMMEDIATE");
  try {
    const old=kiroMode(db,root,thread);
    const agy=db.prepare("SELECT * FROM frontdesk_modes WHERE root=? AND thread=?").get(root,thread);
    if ((expectedRevision!==undefined && old.revision!==expectedRevision) ||
        (expectedAgyTurn!==undefined && (agy?.control_turn ?? null)!==expectedAgyTurn))
      throw Error("接待选择已改变，请刷新后重试。");
    const active=options.active ?? old.active, model=options.model ?? old.model;
    const full=active && (options.fullExecution ?? old.fullExecution);
    if (!validModel(model) || (!active && options.fullExecution)) throw Error("无效的 Kiro 设置。");
    const ms=draft?.changed_ms ?? Date.now();
    if (draft) {
      if (agy || old.revision || !db.prepare(`DELETE FROM frontdesk_drafts WHERE client=? AND control=?
        AND (root=? OR root='') AND active=0 AND full_execution=?
        AND control IN (SELECT control FROM kiro_drafts WHERE model=?)`)
        .run(draft.client,draft.control,root,Number(full),model).changes) throw Error("Kiro 草稿已改变。");
      db.prepare("DELETE FROM kiro_drafts WHERE control=?").run(draft.control);
    }
    if (active || old.active || options.model) {
      saveMode(db,root,thread,active,full,model,active ? options.accountKey ?? old.accountKey : null,ms);
      if (active || old.active) {
        const control="kiro-"+randomUUID();
        db.prepare("INSERT OR REPLACE INTO frontdesk_modes VALUES(?,?,0,?)").run(root,thread,control);
        db.prepare("INSERT INTO frontdesk_switches(root,thread,control_turn,active,changed_ms,full_execution) VALUES(?,?,?,0,?,0)")
          .run(root,thread,control,ms);
      }
    }
    const result=kiroMode(db,root,thread);
    db.exec("COMMIT");
    try { if (db.location?.()) writeFileSync(path.join(path.dirname(db.location()),"mode-changed"),""); } catch {}
    return result;
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}
export function kiroTurn(db,key) {
  return exists(db,"kiro_turns") && db.prepare("SELECT * FROM kiro_turns WHERE root=? AND thread=? AND turn=?").get(...key);
}
export function freezeKiro(db,key,kind,mode) {
  const full=kind==="full" || (["chat","select"].includes(kind) && mode.fullExecution);
  const scope=kind==="chat" || kind==="select" ? mode.revision : null;
  db.exec("BEGIN IMMEDIATE");
  try {
    const old=db.prepare("SELECT control_turn FROM frontdesk_modes WHERE root=? AND thread=?").get(key[0],key[1]);
    db.prepare("INSERT OR IGNORE INTO kiro_authority(root,thread,turn,revision,agy_turn) VALUES(?,?,?,?,?)")
      .run(...key,mode.revision ?? null,old?.control_turn ?? null);
    db.prepare(`INSERT OR IGNORE INTO kiro_turns(root,thread,turn,kind,model,full,scope,account,updated)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(...key,kind,mode.model,Number(full),scope,mode.accountKey ?? null,Date.now());
    db.exec("COMMIT");
    return kiroTurn(db,key);
  } catch(e) {db.exec("ROLLBACK"); throw e;}
}
export function excludedKiroTurns(db,root,thread) {
  return new Set(exists(db,"kiro_turns") ? db.prepare("SELECT turn FROM kiro_turns WHERE root=? AND thread=?")
    .all(root,thread).map(r=>r.turn) : []);
}
export function recordKiroUsage(db,key,n,usage) {
  const row=kiroTurn(db,key);
  const {sessionId,turnId,executionId,index,credits,replay}=usage;
  if (replay) return;
  if (!row?.account || !row.sid || sessionId!==row.sid || !(turnId || executionId) ||
      !Number.isSafeInteger(index) || index<0 || !Number.isFinite(credits) || credits<0) {
    db.prepare("UPDATE kiro_turns SET incomplete=1 WHERE root=? AND thread=? AND turn=?").run(...key);
    return;
  }
  db.prepare("INSERT OR IGNORE INTO kiro_cost VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(row.account,sessionId,String(turnId || executionId),index,...key,n,credits,Date.now());
}
export function kiroUsage(db,root,thread) {
  if (!exists(db,"kiro_cost")) return null;
  const args=thread ? [root,thread] : root ? [root] : [];
  const where=thread ? " AND root=? AND thread=?" : root ? " AND root=?" : "";
  const account=thread && kiroMode(db,root,thread).accountKey;
  const last=db.prepare("SELECT * FROM kiro_turns WHERE calls>0"+where+(account ? " AND account=?" : "")+
    " ORDER BY updated DESC,rowid DESC LIMIT 1").get(...args,...(account ? [account]:[]));
  if (!last) return null;
  const total=db.prepare("SELECT SUM(credits) AS amount FROM kiro_cost WHERE account=?"+where).get(last.account,...args);
  const current=db.prepare("SELECT SUM(credits) AS amount FROM kiro_cost WHERE root=? AND thread=? AND turn=?")
    .get(last.root,last.thread,last.turn);
  const missing=db.prepare("SELECT 1 FROM kiro_turns WHERE account=? AND (incomplete=1 OR pending=1)"+where+" LIMIT 1").get(last.account,...args);
  return {credits:total.amount,turnCredits:current.amount,incomplete:!!missing,updatedMs:last.updated,model:last.model};
}
