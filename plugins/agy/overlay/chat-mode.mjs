import { watch, openSync, closeSync, fstatSync, readSync, readdirSync, readFileSync, statSync } from "node:fs";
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
export function routeReader() {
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

// A same-title navigation may not change the accessibility name. Follow
// local route records from the active desktop process only. File times
// are wakeups, never proof of the selected chat.
export function watchRoutes(changed) {
  const read = routeReader();
  let latest, pid, last, timer, watcher;
  function routes(header) {
    const result = read(header);
    latest=header;
    pid="-"+header.pid+"-t0-";
    last=result.join(",");
    return result;
  }
  try {
    watcher=watch(logs,{recursive:true},(_,file)=>{
      if(!latest || timer || !file?.includes(pid) || !file.endsWith(".log")) return;
      timer=setTimeout(()=>{
        timer=null;
        const before=last;
        try {routes(latest);} catch {last="";}
        if (before!==last) changed();
      },45);
    });
    watcher.on("error",()=>watcher.close());
  } catch { /* No local desktop logs yet. Foreground reads still poll. */ }
  return {routes,close(){clearTimeout(timer);watcher?.close();}};
}

function matchesHeader(header, row) {
  if (!header.title || row.title !== header.title) return false;
  if (!header.project) return header.titleButton === true;
  const names = row.projectNames ?? [path.win32.basename(row.cwd)];
  return names.some(name => name.toLowerCase() === header.project.toLowerCase());
}

const normalizeRoot = p => path.win32.normalize(p.replace(/^\\\\\?\\/,"")).replace(/\\$/,"").toLowerCase();
function projectReader(home) {
  const file = path.join(home,".codex-global-state.json");
  let stamp, projects, assignments;
  function refresh() {
    const info = statSync(file,{throwIfNoEntry:false});
    if (!info) { stamp=undefined; projects={}; assignments={}; return; }
    const next = info.size+"/"+info.mtimeMs;
    if (next !== stamp) {
      const state = JSON.parse(readFileSync(file,"utf8"));
      projects = state["local-projects"] ?? {};
      assignments = state["thread-project-assignments"] ?? {};
      stamp = next;
    }
  }
  function annotate(rows) {
    refresh();
    for (const row of rows) {
      const assigned = assignments[row.id];
      const project = assigned?.projectKind === "local" && projects[assigned.projectId];
      if (project?.name) row.projectNames = [project.name];
      else {
        const cwd = normalizeRoot(row.cwd);
        const names = Object.values(projects).filter(p => p?.name && p.rootPaths?.some(root => normalizeRoot(root) === cwd)).map(p => p.name);
        if (names.length) row.projectNames = names;
      }
    }
  }
  // A visible project picker can establish the project before the first
  // prompt. It never establishes a chat, even if a draft already exists.
  function primaryRoot(catalog, name) {
    if (!name) return null;
    const key=name.toLowerCase();
    const modern=catalog?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").get();
    if (modern) {
      const matches=catalog.prepare(
        "SELECT p.name, r.path FROM projects p LEFT JOIN project_roots r ON r.project_id=p.id AND r.position=0"
      ).all().filter(p=>p.name?.toLowerCase()===key);
      // Migrated names in global state may be stale. Never use them to
      // disambiguate the current project's name.
      return matches.length===1 ? matches[0].path : null;
    }
    refresh();
    const matches=Object.values(projects).filter(p=>p.name?.toLowerCase()===key);
    return matches.length===1 ? matches[0].rootPaths?.[0] : null;
  }
  return {annotate,primaryRoot};
}

export function selectChat(header, rows, ids) {
  const matches = rows.filter(row => matchesHeader(header,row));
  if (header.documentRoute) {
    const url = new URL(header.documentRoute, "app://-");
    if (!/^\/local\/[\da-f-]{36}$/i.test(url.pathname) || (url.searchParams.get("hostId") ?? "local") !== "local") return null;
    return matches.find(row => row.id === url.pathname.slice(7)) ?? null;
  }
  const routed = matches.filter(row => ids.includes(row.id));
  if (routed.length !== 1) return null;
  const row = routed[0];
  // An attached thread can inherit its parent's title. Only the routed parent
  // may ignore its own direct attachments in the same project. Never pick the
  // last-used independent namesake or redirect a child's route to its parent.
  if (matches.length > 1 && (row.parentId || !matches.every(m => m === row ||
      (m.parentId === row.id && normalizeRoot(m.cwd) === normalizeRoot(row.cwd))))) return null;
  return row;
}

function hookFields(hooks) {
  const problems = hooks.checks?.filter(c => c.status !== "ready") ?? [];
  const reasons = {missing:"未登记",disabled:"未启用",review_required:"待审阅"};
  const states = new Set(problems.map(c => reasons[c.status]));
  const hookLabel = hooks.status === "ready" ? "Hooks 已就绪" : hooks.status === "unknown" ? "Hooks 未核验" :
    states.size === 1 && !states.has(undefined) ? "Hooks " + [...states][0] : "Hooks 需处理";
  return {hookState:hooks.status, hookLabel, checks:hooks.checks, hint:hooks.status === "unknown" ? "未能读取当前项目的 Hook 状态。" :
    [problems.map(c => c.name + "：" + reasons[c.status]).join("；"),hooks.hint].filter(Boolean).join("。") || null};
}

export function cardModes({readRoutes = routeReader(), checkHooks = hookStatus, prior = null, confirm,
  home = process.env.CODEX_HOME || path.join(homedir(),".codex")} = {}) {
  const indexFile = path.join(home,"session_index.jsonl");
  const {annotate,primaryRoot} = projectReader(home);
  let catalog, current=prior, indexStamp, parentColumn;
  const names = new Map(), byTitle = new Map();
  async function inspect(header, clickedToken, control = "reception", channel) {
    const unknown = (label = "正在识别当前聊天") => { current = null; return { available:false, token:"", label }; };
    const refresh = Boolean(clickedToken) || control === "refreshHooks";
    function withHooks(root, mode) {
      const finish = async () => {
        try { return {...mode, ...hookFields(await checkHooks(root, undefined, refresh))}; }
        catch { return {...mode, ...hookFields({status:"unknown"})}; }
      };
      if (!channel) return finish();
      channel.finish = finish();
      return {...mode, hookState:"checking"};
    }
    const file=path.join(home,"state_5.sqlite");
    if (header?.newChat && !header.title) {
      const draft={...unknown("发送首条消息后自动识别"),newChat:true};
      if (header.documentRoute) {
        const url=new URL(header.documentRoute,"app://-");
        if ((url.searchParams.get("hostId") ?? "local")!=="local" ||
            (url.pathname!=="/" && !/^\/local\/client-new-thread:[\da-f-]+$/i.test(url.pathname))) return unknown();
      }
      if (!header.project) return draft;
      try {
        if (!catalog && statSync(file,{throwIfNoEntry:false})) catalog=new DatabaseSync(file,{readOnly:true});
        const dir=primaryRoot(catalog,header.project);
        if (!dir || !path.isAbsolute(dir)) return {...draft,projectUnverified:true};
        const root=await rootKey(dir.replace(/^\\\\\?\\/,""));
        if (channel?.cancelled()) return draft;
        return withHooks(root,{...draft,label:"新聊天 · 发送首条消息后显示开关"});
      } catch { return {...draft,projectUnverified:true}; }
    }
    if (!header?.title || (!header.project && header.titleButton !== true)) return unknown();
    let db;
    let failureLabel = "聊天记录未能读取";
    try {
      catalog ??= new DatabaseSync(file,{readOnly:true});
      const info = statSync(indexFile,{throwIfNoEntry:false});
      const stamp = info ? info.size+"/"+info.mtimeMs : "missing";
      if (indexStamp !== stamp) {
        const records = info ? readFileSync(indexFile,"utf8").trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
        names.clear();
        for (const r of records) if (r.id && typeof r.thread_name === "string") names.set(r.id,r.thread_name);
        byTitle.clear();
        for (const [id,title] of names) {
          if (!byTitle.has(title)) byTitle.set(title,[]);
          byTitle.get(title).push(id);
        }
        indexStamp = stamp;
      }
      let direct;
      if (header.documentRoute) {
        const url = new URL(header.documentRoute,"app://-");
        if (!/^\/local\/[\da-f-]{36}$/i.test(url.pathname) || (url.searchParams.get("hostId") ?? "local") !== "local")
          return unknown();
        direct = url.pathname.slice(7);
      }
      const named = byTitle.get(header.title) ?? [];
      const where = direct ? "id=?" : named.length ? "title=? OR id IN ("+named.map(()=>"?").join(",")+")" : "title=?";
      parentColumn ??= catalog.prepare("SELECT 1 FROM pragma_table_info('threads') WHERE name='attached_thread_parent_id'").get()
        ? "attached_thread_parent_id" : "NULL";
      const rows = catalog.prepare("SELECT id,cwd,title,"+parentColumn+" AS parentId FROM threads WHERE "+where).all(...(direct ? [direct] : [header.title,...named]));
      for (const row of rows) row.title = names.get(row.id) ?? row.title;
      if (header.project) annotate(rows);
      const matches = rows.filter(row => matchesHeader(header,row));
      if (!matches.length) return unknown();
      let ids = [];
      if (!header.documentRoute) {
        try { ids = readRoutes(header); } catch { /* The foreground header still allows read-only display. */ }
      }
      const confirmed = selectChat(header,matches,ids);
      if (!confirmed && header.documentRoute) return unknown();
      if (!confirmed && matches.length > 1) {
        const unbound = unknown("同名聊天，开关暂不可用");
        const sameProject = matches.every(m => normalizeRoot(m.cwd) === normalizeRoot(matches[0].cwd));
        if (!sameProject || (!header.project && !matches.some(m => ids.includes(m.id)))) return unbound;
        // A shared project permits a read-only Hook check, never a chat toggle.
        const root = await rootKey(matches[0].cwd.replace(/^\\\\\?\\/,""));
        return withHooks(root,unbound);
      }
      // With no visible project, a title alone cannot even establish which
      // project's saved settings to display. Require a matching local route.
      if (!confirmed && !header.project) return unknown();
      const row = confirmed ?? matches[0];
      failureLabel = "接待状态未能读取";
      const root = await rootKey(row.cwd.replace(/^\\\\\?\\/,""));
      if (channel?.cancelled()) return unknown();
      if (confirmed && clickedToken && confirm && !await confirm())
        return unknown("聊天已切换，请重新操作");
      if (confirmed && clickedToken && !direct) {
        // The desktop route may have changed while resolving the project path.
        if (selectChat(header,matches,readRoutes(header))?.id !== confirmed.id) return unknown("聊天已切换，请重新操作");
      }
      db = confirmed && clickedToken ? registry(true) : readModeRegistry();
      let mode = frontdeskMode(db, root, row.id);
      const same = current && current.hwnd === header.hwnd && current.id === row.id && current.epoch === header.epoch &&
        current.pid === header.pid && current.started === header.started &&
        current.root === root && current.turn === mode.turn && current.active === mode.active && current.fullExecution === mode.fullExecution;
      const stale = !!clickedToken && !(confirmed && same && clickedToken === current.token);
      if (clickedToken && !stale) {
        if (control === "fullExecution")
          mode = changeFrontdesk(db,root,row.id,true,"card-"+randomUUID(),mode,!mode.fullExecution);
        else if (control === "reception")
          mode = changeFrontdesk(db,root,row.id,!mode.active,"card-"+randomUUID(),mode);
      }
      if (!confirmed) current = null;
      else if (!same || clickedToken)
        current = { hwnd:header.hwnd, epoch:header.epoch, pid:header.pid, started:header.started, id:row.id, root, ...mode, token:randomUUID() };
      return withHooks(root,{ available:true, ...(stale ? {stale:true} : {}), readOnly:!confirmed, token:current?.token ?? "", active:mode.active, fullExecution:mode.fullExecution });
    } catch { return unknown(failureLabel); } finally { db?.close(); }
  }
  inspect.close = () => {catalog?.close();catalog=undefined;current=null;};
  inspect.binding = () => current;
  return inspect;
}
