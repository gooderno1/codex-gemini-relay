import { openSync, closeSync, fstatSync, readSync, readdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { registry, readModeRegistry, frontdeskMode, changeFrontdesk } from "../lib/registry.mjs";
import { rootKey } from "../lib/history.mjs";
import { hookStatus } from "../lib/routing.mjs";

// Only accept routes emitted by the current desktop process, after it started.
export function updateRoutes(routes, lines, since) {
  for (const line of lines.split("\n")) {
    if (!line.includes("IAB_LIFECYCLE received browser sidebar owner sync ")) continue;
    const time = Date.parse(line.split(" ", 1)[0]);
    const window = /\bwindowId=(\d+)\b/.exec(line)?.[1];
    if (!window || !(time >= since) || (routes.get(window)?.time ?? 0) > time) continue;
    const route = /\bownerRoutePath=(\S+)/.exec(line)?.[1];
    const match = /^\/local\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\?([^#]*))?$/i.exec(route ?? "");
    const host = match && new URLSearchParams(match[2]).get("hostId");
    routes.set(window, {time, id:match && (!host || host === "local") ? match[1] : null});
  }
}

const logs = path.join(homedir(), "AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/Codex/Logs");
function routeReader() {
  let processKey, positions, routes;
  return (header) => {
    const key = header.pid + "/" + header.started;
    if (key !== processKey) {
      processKey = key;
      positions = new Map();
      routes = new Map();
    }
    // Include the launch day for a desktop left open overnight.
    const days = new Set([header.started, Date.now()-86400000, Date.now()].flatMap(ms => {
      const d = new Date(ms);
      return [d.toISOString().slice(0,10), [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-")];
    }));
    for (const day of [...days].sort()) {
      const dir = path.join(logs, ...day.split("-"));
      let files;
      try { files = readdirSync(dir); } catch (e) { if (e.code === "ENOENT") continue; throw e; }
      for (const name of files.filter(f => f.includes("-"+header.pid+"-t0-") && f.endsWith(".log")).sort()) {
        const file = path.join(dir,name);
        const fd = openSync(file,"r");
        try {
          const size = fstatSync(fd).size;
          let offset = positions.get(file) ?? 0;
          if (offset > size) { positions.clear(); routes.clear(); return []; }
          if (size === offset) continue;
          // An old rotated file may be large. Keep only complete records.
          let fragment = "";
          while (offset < size) {
            const buf = Buffer.alloc(Math.min(size-offset,262144));
            const count = readSync(fd,buf,0,buf.length,offset);
            if (!count) break;
            offset += count;
            fragment += buf.toString("latin1",0,count);
            const last = fragment.lastIndexOf("\n") + 1;
            updateRoutes(routes,fragment.slice(0,last),header.started);
            fragment = fragment.slice(last);
          }
          positions.set(file,offset-fragment.length);
        } finally { closeSync(fd); }
      }
    }
    return [...routes.values()].map(r => r.id).filter(Boolean);
  };
}

export function selectChat(header, rows, ids) {
  const matches = rows.filter(r => r.title === header.title &&
    path.win32.basename(r.cwd).toLowerCase() === header.project.toLowerCase());
  // An identical title and project can survive a navigation before the next
  // route notification. Do not grant a write using that stale notification.
  if (matches.length !== 1 || !ids.includes(matches[0].id)) return null;
  return matches[0];
}

export function cardModes({readRoutes = routeReader(), checkHooks = hookStatus,
  home = process.env.CODEX_HOME || path.join(homedir(),".codex")} = {}) {
  const indexFile = path.join(home,"session_index.jsonl");
  let catalog, current, indexStamp;
  const names = new Map();
  return async function inspect(header, clickedToken, control = "reception") {
    const unknown = (label = "当前聊天待识别") => { current = null; return { available:false, token:"", active:false, label }; };
    if (!header?.title || !header.project) return unknown();
    let db;
    try {
      catalog ??= new DatabaseSync(path.join(home,"state_5.sqlite"),{readOnly:true});
      const info = statSync(indexFile);
      const stamp = info.size+"/"+info.mtimeMs;
      if (indexStamp !== stamp) {
        const records = readFileSync(indexFile,"utf8").trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line));
        names.clear();
        for (const r of records) if (r.id && typeof r.thread_name === "string") names.set(r.id,r.thread_name);
        indexStamp = stamp;
      }
      const named = [...names].filter(([,v])=>v===header.title).map(([id])=>id);
      const where = named.length ? "title=? OR id IN ("+named.map(()=>"?").join(",")+")" : "title=?";
      const rows = catalog.prepare("SELECT id,cwd,title FROM threads WHERE "+where).all(header.title,...named);
      for (const row of rows) row.title = names.get(row.id) ?? row.title;
      const row = selectChat(header,rows,readRoutes(header));
      if (!row) {
        const duplicates = rows.filter(r => r.title === header.title && path.win32.basename(r.cwd).toLowerCase() === header.project.toLowerCase());
        return unknown(duplicates.length > 1 ? "同名聊天 · 请用命令" : "当前聊天待识别");
      }
      const root = await rootKey(row.cwd.replace(/^\\\\\?\\/,""));
      db = clickedToken ? registry(true) : readModeRegistry();
      let mode = frontdeskMode(db, root, row.id);
      const same = current && current.hwnd === header.hwnd && current.id === row.id &&
        current.root === root && current.turn === mode.turn && current.active === mode.active && current.fullExecution === mode.fullExecution;
      if (clickedToken && same && clickedToken === current.token) {
        if (control === "fullExecution")
          mode = changeFrontdesk(db,root,row.id,true,"card-"+randomUUID(),mode,!mode.fullExecution);
        else if (control === "reception")
          mode = changeFrontdesk(db,root,row.id,!mode.active,"card-"+randomUUID(),mode);
      }
      if (!same || clickedToken)
        current = { hwnd:header.hwnd, id:row.id, root, ...mode, token:randomUUID() };
      const hooks = await checkHooks(root, undefined, Boolean(clickedToken));
      const ready = hooks.status === "ready";
      const label = !ready && mode.active ? "取消待启用的接待" : null;
      return { available:true, token:current.token, active:mode.active && ready, fullExecution:mode.fullExecution,
        label, hookState:hooks.status, hint:hooks.hint };
    } catch { return unknown(); } finally { db?.close(); }
  };
}
