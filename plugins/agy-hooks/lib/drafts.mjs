
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { routeReader } from "./desktop-routes.mjs";

import { defaultKiroModel, validModel } from "./kiro-commands.mjs";
function withKiro(db) {
  return db?.prepare("SELECT 1 FROM sqlite_schema WHERE name='kiro_drafts'").get()
    ? "SELECT d.*,k.model,k.account FROM frontdesk_drafts d LEFT JOIN kiro_drafts k USING(control)"
    : "SELECT *,NULL AS model,NULL AS account FROM frontdesk_drafts";
}
const hasDrafts = db => db?.prepare("SELECT 1 FROM sqlite_schema WHERE name='frontdesk_drafts'").get();
const age = 24*60*60*1000;

export function draftMode(db,root,header,selection) {
  const row = hasDrafts(db) && db.prepare(
    withKiro(db)+" WHERE client=? AND pid=? AND started=? AND window_id=? AND changed_ms>=?"
  ).get(selection.client,header.pid,header.started,selection.window,Date.now()-age);
  if (row?.model && (!row.root || row.root===root)) return {active:true,provider:"kiro",model:row.model,revision:row.control,turn:row.control,fullExecution:!!row.full_execution,...(row.account ? {accountKey:row.account}:{})};
  const active = !!row?.active && (!row.root || row.root===root);
  return {turn:row?.control ?? null,active,fullExecution:active && !!row.full_execution};
}

export function toggleDraft(db,root,header,selection,previous,control,options={}) {
  const kiro=control.startsWith("kiro"), same=kiro===(previous.provider==="kiro");
  const selecting=control.startsWith("kiroModel:");
  const full=control==="fullExecution" || control==="kiroFull";
  const active=full || selecting || !same || !previous.active;
  const model=selecting ? control.slice(10) : options.model ?? previous.model ?? defaultKiroModel;
  if (kiro && !validModel(model)) throw Error("Kiro 模型名称无效");
  const revision="draft-"+randomUUID();
  const now = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS frontdesk_drafts(
      client TEXT PRIMARY KEY, pid INTEGER NOT NULL, started INTEGER NOT NULL, window_id TEXT NOT NULL,
      root TEXT NOT NULL, control TEXT NOT NULL, changed_ms INTEGER NOT NULL,
      active INTEGER NOT NULL, full_execution INTEGER NOT NULL)`);
    db.prepare("DELETE FROM frontdesk_drafts WHERE changed_ms<?").run(now-age);
    const result=db.prepare(`INSERT INTO frontdesk_drafts VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(client) DO UPDATE SET root=excluded.root,control=excluded.control,changed_ms=excluded.changed_ms,
      active=excluded.active,full_execution=excluded.full_execution WHERE control=? AND pid=excluded.pid
      AND started=excluded.started AND window_id=excluded.window_id`)
      .run(selection.client,header.pid,header.started,selection.window,root,revision,
        now,Number(active && !kiro),Number(selecting ? !!previous.fullExecution : full && !(same && previous.fullExecution)),previous.turn);
    if (!result.changes) throw Error("草稿选择已改变");
    db.prepare("DELETE FROM kiro_drafts WHERE control NOT IN (SELECT control FROM frontdesk_drafts)").run();
    if (kiro && active) db.prepare("INSERT INTO kiro_drafts VALUES(?,?,?)").run(revision,model,options.accountKey ?? previous.accountKey ?? null);
    const mode=draftMode(db,root,header,selection);
    db.exec("COMMIT");
    return mode;
  } catch(error) { db.exec("ROLLBACK"); throw error; }
}

// Match an explicit draft-to-thread transition, never the next chat in a project.
// The desktop can publish the concrete route shortly after UserPromptSubmit.
export async function findDraft(db,root,thread,turn,makeReader=routeReader,wait=true) {
  if (turn[14]!=="7" || !hasDrafts(db)) return null;
  // Desktop preallocates thread IDs before typing. Only the turn timestamp
  // tells us whether the user had already chosen reception at submission.
  const submitted=parseInt(turn.replaceAll("-","").slice(0,12),16);
  const rows=db.prepare(`${withKiro(db)} WHERE (active=1 OR model IS NOT NULL) AND (root=? OR root='')
    AND changed_ms BETWEEN ? AND ?`).all(root,Date.now()-age,submitted);
  if (!rows.length) return null;
  const readers=new Map(), matches=new Map();
  for (const row of rows) {
    const key=row.pid+"/"+row.started;
    if (readers.has(key)) continue;
    const seen=new Set();
    const read=makeReader(undefined,event=>{
      if (!event.id || !event.client || seen.has(event.client)) return;
      seen.add(event.client);
      if (event.id!==thread || Math.abs(event.time-submitted)>10000) return;
      const selected=rows.find(r=>r.pid===row.pid && r.started===row.started && r.window_id===event.window &&
        r.client===event.client && event.time>=r.changed_ms);
      if (selected) matches.set(selected.client,selected);
    });
    readers.set(key,()=>read.entries(row));
  }
  for (const ms of [0,80,160,300,500,800]) {
    if (ms) await delay(ms);
    let sending=false;
    for (const read of readers.values()) {
      const entries=read();
      if (entries.some(e=>e.pending && Math.abs(e.time-submitted)<10000 &&
        rows.some(r=>r.client===e.client && r.window_id===e.window))) sending=true;
    }
    if (!wait || matches.size || !sending) break;
  }
  return matches.size===1 ? matches.values().next().value : null;
}
