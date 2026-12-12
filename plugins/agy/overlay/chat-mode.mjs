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

function matchesHeader(header, row) {
  if (!header.title || row.title !== header.title) return false;
  if (!header.project) return header.titleButton === true;
  const names = row.projectNames ?? [path.win32.basename(row.cwd)];
  return names.some(name => name.toLowerCase() === header.project.toLowerCase());
}

function projectReader(home) {
  const file = path.join(home,".codex-global-state.json");
  let stamp, projects, assignments;
  const normalize = p => path.win32.normalize(p.replace(/^\\\\\?\\/,"")).replace(/\\$/,"").toLowerCase();
  return rows => {
    const info = statSync(file,{throwIfNoEntry:false});
    if (!info) return;
    const next = info.size+"/"+info.mtimeMs;
    if (next !== stamp) {
      const state = JSON.parse(readFileSync(file,"utf8"));
      projects = state["local-projects"] ?? {};
      assignments = state["thread-project-assignments"] ?? {};
      stamp = next;
    }
    for (const row of rows) {
      const assigned = assignments[row.id];
      const project = assigned?.projectKind === "local" && projects[assigned.projectId];
      if (project?.name) row.projectNames = [project.name];
      else {
        const cwd = normalize(row.cwd);
        const names = Object.values(projects).filter(p => p?.name && p.rootPaths?.some(root => normalize(root) === cwd)).map(p => p.name);
        if (names.length) row.projectNames = names;
      }
    }
  };
}

export function selectChat(header, rows, ids) {
  const matches = rows.filter(row => matchesHeader(header,row));
  if (header.documentRoute) {
    const url = new URL(header.documentRoute, "app://-");
    if (!/^\/local\/[\da-f-]{36}$/i.test(url.pathname) || (url.searchParams.get("hostId") ?? "local") !== "local") return null;
    return matches.find(row => row.id === url.pathname.slice(7)) ?? null;
  }
  // An identical title and project can survive a navigation before the next
  // route notification. Do not grant a write using that stale notification.
  if (matches.length !== 1 || !ids.includes(matches[0].id)) return null;
  return matches[0];
}

export function cardModes({readRoutes = routeReader(), checkHooks = hookStatus,
  home = process.env.CODEX_HOME || path.join(homedir(),".codex")} = {}) {
  const indexFile = path.join(home,"session_index.jsonl");
  const resolveProjects = projectReader(home);
  let catalog, current, indexStamp;
  const names = new Map();
  return async function inspect(header, clickedToken, control = "reception") {
    const unknown = (label = "正在识别当前聊天") => { current = null; return { available:false, token:"", label }; };
    if (!header?.title || (!header.project && header.titleButton !== true)) return unknown();
    let db;
    let failureLabel = "聊天记录未能读取";
    try {
      catalog ??= new DatabaseSync(path.join(home,"state_5.sqlite"),{readOnly:true});
      const info = statSync(indexFile,{throwIfNoEntry:false});
      const stamp = info ? info.size+"/"+info.mtimeMs : "missing";
      if (indexStamp !== stamp) {
        const records = info ? readFileSync(indexFile,"utf8").trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
        names.clear();
        for (const r of records) if (r.id && typeof r.thread_name === "string") names.set(r.id,r.thread_name);
        indexStamp = stamp;
      }
      const named = [...names].filter(([,v])=>v===header.title).map(([id])=>id);
      const where = named.length ? "title=? OR id IN ("+named.map(()=>"?").join(",")+")" : "title=?";
      const rows = catalog.prepare("SELECT id,cwd,title FROM threads WHERE "+where).all(header.title,...named);
      for (const row of rows) row.title = names.get(row.id) ?? row.title;
      if (header.project) resolveProjects(rows);
      const matches = rows.filter(row => matchesHeader(header,row));
      if (!matches.length) return unknown();
      let ids = [];
      if (!header.documentRoute && matches.length === 1) {
        try { ids = readRoutes(header); } catch { /* The foreground header still allows read-only display. */ }
      }
      const confirmed = selectChat(header,matches,ids);
      if (!confirmed && header.documentRoute) return unknown();
      if (!confirmed && matches.length > 1) return unknown("同名聊天待区分");
      // With no visible project, a title alone cannot even establish which
      // project's saved settings to display. Require a matching local route.
      if (!confirmed && !header.project) return unknown();
      const row = confirmed ?? matches[0];
      failureLabel = "接待状态未能读取";
      const root = await rootKey(row.cwd.replace(/^\\\\\?\\/,""));
      db = confirmed && clickedToken ? registry(true) : readModeRegistry();
      let mode = frontdeskMode(db, root, row.id);
      const same = current && current.hwnd === header.hwnd && current.id === row.id &&
        current.root === root && current.turn === mode.turn && current.active === mode.active && current.fullExecution === mode.fullExecution;
      if (confirmed && clickedToken && same && clickedToken === current.token) {
        if (control === "fullExecution")
          mode = changeFrontdesk(db,root,row.id,true,"card-"+randomUUID(),mode,!mode.fullExecution);
        else if (control === "reception")
          mode = changeFrontdesk(db,root,row.id,!mode.active,"card-"+randomUUID(),mode);
      }
      if (!confirmed) current = null;
      else if (!same || clickedToken)
        current = { hwnd:header.hwnd, id:row.id, root, ...mode, token:randomUUID() };
      const hooks = await checkHooks(root, undefined, Boolean(clickedToken) || control === "refreshHooks");
      const problems = hooks.checks?.filter(c => c.status !== "ready") ?? [];
      const reasons = {missing:"未登记",disabled:"未启用",review_required:"待审阅"};
      const states = new Set(problems.map(c => reasons[c.status]));
      const hookLabel = states.size === 1 && !states.has(undefined) ? "Hooks " + [...states][0] : "Hooks 需处理";
      return { available:true, readOnly:!confirmed, token:current?.token ?? "", active:mode.active, fullExecution:mode.fullExecution,
        hookState:hooks.status, hookLabel, checks:hooks.checks, hint:hooks.status === "unknown" ? "未能读取当前项目的 Hook 状态。" :
          [problems.map(c => c.name + "：" + reasons[c.status]).join("；"),hooks.hint].filter(Boolean).join("。") || null };
    } catch { return unknown(failureLabel); } finally { db?.close(); }
  };
}
