import { watch, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { registry, readModeRegistry, frontdeskMode, changeFrontdesk } from "../lib/registry.mjs";
import { rootKey } from "../lib/history.mjs";
import { hookStatus } from "../lib/routing.mjs";

import { logs, routeReader, selectedDraft } from "../lib/desktop-routes.mjs";
import { draftMode, toggleDraft } from "../lib/drafts.mjs";
export { routeReader, updateRoutes } from "../lib/desktop-routes.mjs";

// A same-title navigation may not change the accessibility name. Follow
// local route records from the active desktop process only. File times
// are wakeups, never proof of the selected chat.
export function watchRoutes(changed) {
  const read = routeReader();
  let latest, pid, last, timer, watcher;
  const fingerprint = header => JSON.stringify(read.entries(header).map(r=>[r.window,r.id,r.pending && r.client]));
  function routes(header) {
    const result = read(header);
    latest=header;
    pid="-"+header.pid+"-t0-";
    last=fingerprint(header);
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
  routes.entries = read.entries;
  return {routes,close(){clearTimeout(timer);watcher?.close();}};
}

function matchesHeader(header, row) {
  if (!header.title || row.title !== header.title) return false;
  if (!header.project) return header.titleButton === true;
  if (header.macOS) {
    const names = row.projectNames ?? [path.posix.basename(row.cwd)];
    return names.some(name => name.normalize("NFC") === header.project.normalize("NFC"));
  }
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
  if (header.macOS && matches.length !== 1) return null;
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

// Electron window IDs in the route log cannot be equated with native AX
// handles. A single standard window and one live route are required together.
function macRoute(header, readRoutes) {
  if (!header.hwnd || header.macWindowCount !== 1 || header.documentRoute ||
      !Number.isSafeInteger(header.pid) || header.pid <= 0 ||
      !Number.isSafeInteger(header.started) || header.started <= 0) return null;
  try {
    const entries = readRoutes.entries(header);
    if (entries.length !== 1) return null;
    const [row] = entries;
    if (!row.window || !Number.isSafeInteger(row.time) || row.time < header.started) return null;
    return (header.newChat ? row.pending && row.client : row.id) ? row : null;
  } catch { return null; }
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
    const route = header?.macOS && macRoute(header,readRoutes);
    if (header?.macOS && (!route || (clickedToken && !confirm))) {
      return unknown("请在单个 Codex 窗口打开目标聊天，或用 /agy");
    }
    // A new route record invalidates the old click even after A → B → A.
    const revision = route ? {routeTime:route.time,routeWindow:route.window} : {};
    function routeUnchanged() {
      if (!route) return true;
      const latest = macRoute(header,readRoutes);
      return latest?.window === route.window && latest.time === route.time &&
        latest.id === route.id && latest.client === route.client;
    }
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
      const prior=current;
      const draft={...unknown("首条消息可用 /agy 开头"),newChat:true};
      if (header.documentRoute) {
        const url=new URL(header.documentRoute,"app://-");
        if ((url.searchParams.get("hostId") ?? "local")!=="local" ||
            (url.pathname!=="/" && !/^\/local\/client-new-thread:[\da-f-]+$/i.test(url.pathname))) return unknown();
      }
      let draftDb;
      try {
        let root="";
        if (header.project) {
          if (!catalog && statSync(file,{throwIfNoEntry:false})) catalog=new DatabaseSync(file,{readOnly:true});
          const dir=primaryRoot(catalog,header.project);
          if (!dir || !path.isAbsolute(dir)) return {...draft,projectUnverified:true};
          root=await rootKey(dir.replace(/^\\\\\?\\/,""));
        }
        if (channel?.cancelled()) return draft;
        const show=mode=>root ? withHooks(root,mode) : mode;
        let selected;
        try { selected=selectedDraft(header,readRoutes); } catch { return show(draft); }
        if (!selected || !routeUnchanged()) return show(draft);
        draftDb=readModeRegistry();
        let mode=draftMode(draftDb,root,header,selected);
        const identity={hwnd:header.hwnd,epoch:header.epoch,pid:header.pid,started:header.started,
          id:selected.client,window:selected.window,root,...revision};
        const same=prior && Object.entries({...identity,...mode}).every(([k,v])=>prior[k]===v);
        const stale=!!clickedToken && (!same || clickedToken!==prior.token);
        if (clickedToken && !stale && ["reception","fullExecution"].includes(control)) {
          if ((confirm && !await confirm()) || channel?.cancelled()) return show({...draft,stale:true});
          const fresh=selectedDraft(header,readRoutes);
          if (fresh?.client!==selected.client || fresh.window!==selected.window || !routeUnchanged()) return show({...draft,stale:true});
          draftDb?.close();
          draftDb=registry(true);
          mode=toggleDraft(draftDb,root,header,selected,mode,control);
        }
        current=same && !clickedToken ? prior : {...identity,...mode,token:randomUUID()};
        return show({newChat:true,available:true,token:current.token,stale,active:mode.active,fullExecution:mode.fullExecution,
          ...(route ? {canDock:header.canDock === true} : {})});
      } catch { return {...draft,projectUnverified:true}; }
      finally { draftDb?.close(); }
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
      if (route && (!routeUnchanged() || confirmed?.id !== route.id))
        return unknown("当前聊天无法唯一确认，请用 /agy");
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
        if (selectChat(header,matches,readRoutes(header))?.id !== confirmed.id || !routeUnchanged())
          return unknown("聊天已切换，请重新操作");
      }
      db = confirmed && clickedToken ? registry(true) : readModeRegistry();
      let mode = frontdeskMode(db, root, row.id);
      const same = current && current.hwnd === header.hwnd && current.id === row.id && current.epoch === header.epoch &&
        current.pid === header.pid && current.started === header.started &&
        current.routeTime === revision.routeTime && current.routeWindow === revision.routeWindow &&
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
        current = { hwnd:header.hwnd, epoch:header.epoch, pid:header.pid, started:header.started, id:row.id, root, ...revision, ...mode, token:randomUUID() };
      return withHooks(root,{ available:true, ...(stale ? {stale:true} : {}),
        ...(route ? {canDock:header.canDock === true} : {}), readOnly:!confirmed, token:current?.token ?? "", active:mode.active, fullExecution:mode.fullExecution });
    } catch { return unknown(failureLabel); } finally { db?.close(); }
  }
  inspect.close = () => {catalog?.close();catalog=undefined;current=null;};
  inspect.binding = () => current;
  return inspect;
}
