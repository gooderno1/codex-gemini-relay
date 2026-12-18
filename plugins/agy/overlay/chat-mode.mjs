import { watch, readFileSync, statSync, readdirSync, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { registry, readModeRegistry, frontdeskMode, changeFrontdesk } from "../lib/registry.mjs";
import { rootKey } from "../lib/history.mjs";
import { hookStatus } from "../lib/routing.mjs";
import { kiroMode, changeKiro, kiroUsage } from "../lib/kiro-state.mjs";
import { probeKiro } from "../lib/kiro.mjs";
import { defaultKiroModel, validModel } from "../lib/kiro-commands.mjs";
import { creditText } from "./format.mjs";

import { logs, routeReader, selectedDraft, updateRoutes } from "../lib/desktop-routes.mjs";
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
    const names = row.projectNames ?? [path.basename(row.cwd)];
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
  function annotate(rows, mac = false) {
    refresh();
    const key = mac ? p => path.normalize(p).normalize("NFC") : normalizeRoot;
    for (const row of rows) {
      if (row.projectName) { row.projectNames = [row.projectName]; continue; }
      const assigned = assignments[row.id];
      const project = assigned?.projectKind === "local" && projects[assigned.projectId];
      if (project?.name) row.projectNames = [project.name];
      else {
        const cwd = key(row.cwd);
        const names = Object.values(projects).filter(p => p?.name && p.rootPaths?.some(root => key(root) === cwd)).map(p => p.name);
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
  return {hookState:hooks.status, kiroReady:hooks.status==="ready" && hooks.kiroReady===true,
    hookLabel, checks:hooks.checks, hint:hooks.status === "unknown" ? "未能读取当前项目的 Hook 状态。" :
    [problems.map(c => c.name + "：" + reasons[c.status]).join("；"),hooks.hint].filter(Boolean).join("。") || null};
}

// Include UTC and local launch dates without walking unrelated log archives.
function macWindowLogs(directory, {started,pid}) {
  const first = new Date(started-86400000).toISOString().slice(0,10);
  const last = new Date(Date.now()+86400000).toISOString().slice(0,10);
  const files = [];
  function visit(dir, prefix) {
    for (const entry of readdirSync(dir,{withFileTypes:true})) {
      const {name} = entry;
      if (prefix.length === 10) {
        if (entry.isFile() && name.includes("-"+pid+"-t0-") && name.endsWith(".log"))
          files.push(path.join(dir,name));
      } else if (entry.isDirectory() && (prefix ? /^\d{2}$/ : /^\d{4}$/).test(name)) {
        const date = prefix ? prefix+"-"+name : name;
        if (date >= first.slice(0,date.length) && date <= last.slice(0,date.length))
          visit(path.join(dir,name),date);
      }
    }
  }
  visit(directory,"");
  return files.sort();
}

// The hook snapshot intentionally keeps the full draft history. Only the Mac
// card needs the current set of windows. Compare event times across rotations,
// never file order or mtime. A close alone cannot select an older window.
export function macBoardRoutes(directory = logs) {
  const positions = new Map(), routes = new Map(), closed = new Map();
  let processKey, lastClose = 0;
  function entries(header) {
    const key = header.pid + "/" + header.started;
    if (processKey !== key) {
      positions.clear(); routes.clear(); closed.clear(); lastClose = 0;
      processKey = key;
    }
    const files = macWindowLogs(directory,header);
    if ([...positions.keys()].some(file=>!files.includes(file))) { processKey = null; return []; }
    for (const file of files) {
      const fd = openSync(file,"r");
      try {
        const {size,ino} = fstatSync(fd);
        const previous = positions.get(file);
        let offset = previous?.offset ?? 0;
        if (offset > size || (previous && previous.ino !== ino)) { processKey = null; return []; }
        let tail = "";
        while (offset < size) {
          const buf = Buffer.alloc(Math.min(size-offset,262144));
          const count = readSync(fd,buf,0,buf.length,offset);
          if (!count) { processKey = null; return []; }
          offset += count;
          const chunk = tail + buf.toString("latin1",0,count);
          const end = chunk.lastIndexOf("\n")+1;
          tail = chunk.slice(end);
          const lines = chunk.slice(0,end);
          updateRoutes(routes,lines,header.started);
          if (!lines.includes("IAB_LIFECYCLE removed browser session window ")) continue;
          for (const [,stamp,id] of lines.matchAll(/^(\S+) info (?:\[browser-session-registry\] )?IAB_LIFECYCLE removed browser session window windowId=(\d+)\r?$/gm)) {
            const time = Date.parse(stamp);
            if (time >= header.started && time > (closed.get(id) ?? 0)) {
              closed.set(id,time);
              lastClose = Math.max(lastClose,time);
            }
          }
        }
        positions.set(file,{ino,offset:offset-tail.length});
      } finally { closeSync(fd); }
    }
    const live = [...routes.values()].filter(row=>row.time > (closed.get(row.window) ?? 0));
    return live.length === 1 && live[0].time <= lastClose ? [] : live;
  }
  const read = header => entries(header).map(row=>row.id).filter(Boolean);
  read.entries = entries;
  return read;
}

// A native AX window and an Electron window have different identifiers.
// Use a local document ID when available. Otherwise require a unique match
// in the catalog and a complete set of window records, never the newest row.
const macAddress = /^\/local\/(client-new-thread:)?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;
function macRoute(header, readRoutes, id, catalog) {
  const count = header.macWindowCount;
  const direct = header.macDocumentRoute?.slice(7);
  try {
    const entries = readRoutes.entries(header);
    if (!entries.length || (!direct && entries.length < count))
      return {label:"未收到窗口切换记录，请切走再切回"};
    if (entries.some(r => !r.window || !Number.isSafeInteger(r.time) || r.time < header.started) ||
        new Set(entries.map(r => r.window)).size !== entries.length || (!direct && entries.length !== count))
      return {label:"多个窗口记录未能区分，请切回目标聊天"};
    if (header.newChat && !direct && count > 1)
      return {label:"未确认当前草稿，首条消息请用 /agy 或 /kiro"};
    if (!direct && count > 1) {
      // An unindexed or remote foreground window may have the same title as
      // a local background chat. A matching count alone is insufficient.
      const known = catalog.prepare("SELECT 1 FROM threads WHERE id=?");
      if (entries.some(r => !r.pending && (!r.id || !known.get(r.id))))
        return {label:"有窗口尚未确认本地聊天，请在目标聊天内操作"};
    }
    const rows = header.newChat
      ? entries.filter(r => r.pending && r.client && (!direct || r.client === direct))
      : entries.filter(r => r.id === id && (!direct || r.id === direct));
    if (rows.length !== 1) return {label:"窗口与聊天记录不一致，请切回目标聊天"};
    return {route:rows[0]};
  } catch { return {label:"无法读取窗口日志，请重启 Codex"}; }
}

function selection(agy,kiro) {
  return kiro.active ? {turn:agy.turn,provider:"kiro",active:true,model:kiro.model,
    accountKey:kiro.accountKey,revision:kiro.revision,fullExecution:kiro.fullExecution} :
    {...agy,revision:kiro.revision,model:kiro.model};
}

function shownMode(mode,binding,usage,warning) {
  const kiro=mode.provider==="kiro";
  const fields={active:mode.active,fullExecution:mode.fullExecution};
  if (warning) fields.warning=warning;
  if (kiro || usage) fields.credits=creditText(usage);
  if (kiro) {
    fields.kiro=true;
    fields.model=mode.model;
    fields.models=binding?.models ?? [];
  }
  return fields;
}

function modelOption({id,context,multiplier}) {
  const limit=Number.isFinite(context) && context>0 ?
    (context%1000===0 ? context/1000+"K" : String(context)) : "上下文未知";
  const cost=Number.isFinite(multiplier) ? multiplier+"×" : "倍率未知";
  return {id,label:[id,limit,cost].join(" · ")};
}

export function cardModes({readRoutes = process.platform === "darwin" ? macBoardRoutes() : routeReader(), checkHooks = hookStatus, probe = probeKiro, prior = null, confirm,
  home = process.env.CODEX_HOME || path.join(homedir(),".codex")} = {}) {
  const indexFile = path.join(home,"session_index.jsonl");
  const {annotate,primaryRoot} = projectReader(home);
  let catalog, current=prior, indexStamp, columns, projectTable;
  const names = new Map(), byTitle = new Map();
  function matchingChats(header,direct) {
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
    const named = byTitle.get(header.title) ?? [];
    columns ??= new Set(catalog.prepare("PRAGMA table_info(threads)").all().map(row=>row.name));
    const parent = columns.has("attached_thread_parent_id") ? "attached_thread_parent_id" : "NULL";
    const mac = header.macOS === true;
    const hasName = mac && columns.has("name");
    const display = hasName ? "COALESCE(NULLIF(name,''),title)" : "title";
    const where = direct ? "id=?" : display+"=?"+(named.length ? " OR id IN ("+named.map(()=>"?").join(",")+")" : "");
    let project = "NULL";
    if (mac && header.project && columns.has("project_id")) {
      projectTable ??= !!catalog.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").get();
      if (projectTable) project = "(SELECT name FROM projects WHERE id=threads.project_id)";
    }
    const rows = catalog.prepare("SELECT id,cwd,"+display+" AS title,"+parent+" AS parentId,"+project+
      " AS projectName FROM threads WHERE "+where).all(...(direct ? [direct] : [header.title,...named]));
    for (const row of rows) row.title = names.get(row.id) ?? row.title;
    if (header.project) annotate(rows,mac);
    return rows.filter(row => matchesHeader(header,row));
  }
  async function inspect(header, clickedToken, control = "reception", channel) {
    const unknown = (label = "正在识别当前聊天") => { current = null; return { available:false, token:"", label }; };
    const refresh = Boolean(clickedToken) || control === "refreshHooks";
    const mac = header?.macOS === true;
    if (mac) {
      if (!header.hwnd || header.documentRoute || (clickedToken && !confirm) ||
          ![header.macWindowCount,header.pid,header.started].every(n => Number.isSafeInteger(n) && n > 0))
        return unknown("请点回目标 Codex 窗口");
      if (header.macDocumentRoute != null) {
        const match = typeof header.macDocumentRoute === "string" && macAddress.exec(header.macDocumentRoute);
        if (!match || !!match[1] !== !!header.newChat) return unknown("无法核对本机聊天地址，请切回目标聊天");
      }
    }
    // A new route record invalidates the old click even after A → B → A.
    let route;
    const revision = {};
    function bindRoute(id) {
      if (!mac) return;
      const result = macRoute(header,readRoutes,id,catalog);
      if (!result.route) return unknown(result.label);
      route = result.route;
      Object.assign(revision,{routeTime:route.time,routeWindow:route.window,windowCount:header.macWindowCount,
        focus:header.macFocusID,macDocumentRoute:header.macDocumentRoute});
    }
    function routeUnchanged() {
      if (!route) return true;
      const {route:latest} = macRoute(header,readRoutes,route.id,catalog);
      return latest?.window === route.window && latest.time === route.time &&
        latest.id === route.id && latest.client === route.client;
    }
    let checked;
    function readiness(root) {
      return checked ??= Promise.resolve().then(()=>checkHooks(root,undefined,refresh)).catch(()=>({status:"unknown"}));
    }
    // A click is the only way to launch Kiro. Verify the selected model against
    // the live account, then confirm foreground identity *after* these awaits.
    async function prepare(root,mode) {
      if (control==="reception" || control==="fullExecution") return {write:true};
      const active=mode.provider==="kiro";
      if (active && control==="kiro") return {write:true,active:false};
      if (active && control==="kiroFull" && mode.fullExecution)
        return {write:true,active:true,fullExecution:false,model:mode.model,accountKey:mode.accountKey};
      if (control!=="kiro" && !(active && (control==="kiroFull" || control==="kiroModels" || control?.startsWith("kiroModel:")))) return {};
      if (!root) return {warning:"先选择开发项目，或在首条消息中使用 /kiro。"};
      const hooks=await readiness(root);
      if (hooks?.status!=="ready" || hooks.kiroReady!==true)
        return {warning:"请先更新插件并审阅启用 Kiro 兼容的三项 Hooks。"};
      let info;
      try { info=await probe(); } catch { return {warning:"无法核验 Kiro CLI，请检查安装及网络。"}; }
      if (info?.error) return {warning:info.error};
      if (!info?.available) return {warning:"未找到 Kiro CLI，请先安装。"};
      if (!info.authenticated || !info.accountKey) return {warning:"请先登录 Kiro CLI，再重试。"};
      if (mode.accountKey && mode.accountKey!==info.accountKey)
        return {warning:"Kiro 账号已变更，请先关闭接待再重新开启。",models:[]};
      const models=(info.models ?? []).filter(m=>validModel(m.id)).map(modelOption);
      if (control==="kiroModels") return {models,warning:models.length ? null : "未能读取可用模型，请稍后重试。"};
      const model=control.startsWith("kiroModel:") ? control.slice(10) : mode.model || defaultKiroModel;
      if (!models.some(m=>m.id===model)) return {models,warning:"该账号暂不可用所选模型，请核对 Kiro 模型列表。"};
      return {write:true,active:true,model,models,accountKey:info.accountKey,
        fullExecution:active && (control==="kiroFull" ? !mode.fullExecution : mode.fullExecution)};
    }
    function withHooks(root, mode) {
      const finish = async () => {
        try { return {...mode, ...hookFields(await readiness(root))}; }
        catch { return {...mode, ...hookFields({status:"unknown"})}; }
      };
      if (!channel) return finish();
      channel.finish = finish();
      return {...mode, hookState:"checking"};
    }
    const file=path.join(home,"state_5.sqlite");
    if (header?.newChat && !header.title) {
      const blocked = bindRoute();
      if (blocked) return blocked;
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
        try { selected=route ?? selectedDraft(header,readRoutes); } catch { return show(draft); }
        if (!selected || !routeUnchanged()) return show(draft);
        draftDb=readModeRegistry();
        let mode=draftMode(draftDb,root,header,selected);
        const identity={hwnd:header.hwnd,epoch:header.epoch,pid:header.pid,started:header.started,
          id:selected.client,window:selected.window,root,...revision};
        const same=prior && prior.provider===mode.provider && Object.entries({...identity,...mode}).every(([k,v])=>prior[k]===v);
        const stale=!!clickedToken && (!same || clickedToken!==prior.token);
        const action=clickedToken && !stale ? await prepare(root,mode) : {};
        if (action.write) {
          if ((confirm && !await confirm()) || channel?.cancelled()) return show({...draft,stale:true});
          const fresh=route ?? selectedDraft(header,readRoutes);
          if (fresh?.client!==selected.client || fresh.window!==selected.window || !routeUnchanged()) return show({...draft,stale:true});
          draftDb?.close();
          draftDb=registry(true);
          mode=toggleDraft(draftDb,root,header,selected,mode,control,action);
        }
        current=same && !clickedToken ? prior : {...identity,...mode,token:randomUUID(),
          models:mode.provider==="kiro" ? action.models ?? (same ? prior.models : null) ?? [] : []};
        return show({newChat:true,available:true,token:current.token,stale,...shownMode(mode,current,null,action.warning),
          ...(route ? {canDock:header.canDock === true} : {})});
      } catch { return {...draft,projectUnverified:true}; }
      finally { draftDb?.close(); }
    }
    if (!header?.title || (mac && header.newChat) || (!header.project && header.titleButton !== true)) return unknown();
    let db;
    let failureLabel = "聊天记录未能读取";
    try {
      catalog ??= new DatabaseSync(file,{readOnly:true});
      let direct = mac ? header.macDocumentRoute?.slice(7) : undefined;
      if (header.documentRoute) {
        const url = new URL(header.documentRoute,"app://-");
        if (!/^\/local\/[\da-f-]{36}$/i.test(url.pathname) || (url.searchParams.get("hostId") ?? "local") !== "local")
          return unknown();
        direct = url.pathname.slice(7);
      }
      const matches = matchingChats(header,direct);
      if (!matches.length) return unknown(header.macOS ? "标题或项目与本地记录不符，请重新打开聊天" : undefined);
      if (mac && matches.length !== 1) return unknown("同名聊天无法区分，请在目标聊天内操作");
      const blocked = bindRoute(matches[0].id);
      if (blocked) return blocked;
      let ids = [];
      if (route) ids = [route.id];
      else if (!header.documentRoute) {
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
      db = readModeRegistry();
      let agy = frontdeskMode(db, root, row.id);
      let kiro = kiroMode(db, root, row.id);
      let mode = selection(agy,kiro);
      const same = current && current.hwnd === header.hwnd && current.id === row.id && current.epoch === header.epoch &&
        current.pid === header.pid && current.started === header.started &&
        Object.entries(revision).every(([key,value]) => current[key] === value) &&
        current.root === root && current.provider===mode.provider && current.revision===mode.revision &&
        current.turn === mode.turn && current.active === mode.active && current.fullExecution === mode.fullExecution;
      const stale = !!clickedToken && !(confirmed && same && clickedToken === current.token);
      const action=clickedToken && !stale ? await prepare(root,mode) : {};
      if (action.write) {
        if ((confirm && !await confirm()) || channel?.cancelled()) return unknown("聊天已切换，请重新操作");
        if (mac) {
          const fresh = matchingChats(header,direct);
          if (fresh.length !== 1 || fresh[0].id !== row.id || fresh[0].cwd !== row.cwd || !routeUnchanged())
            return unknown("聊天或项目已切换，请重新操作");
        } else if (!direct && selectChat(header,matches,readRoutes(header))?.id !== confirmed.id) {
          return unknown("聊天已切换，请重新操作");
        }
        db?.close();
        db=registry(true);
        agy=frontdeskMode(db,root,row.id);
        kiro=kiroMode(db,root,row.id);
        if (agy.turn!==mode.turn || kiro.revision!==mode.revision) return unknown("接待设置已更改，请重新操作");
        if (control==="fullExecution" || control==="reception") {
          const full=control==="fullExecution";
          changeFrontdesk(db,root,row.id,full || !agy.active,"card-"+randomUUID(),agy,full && !agy.fullExecution);
        } else {
          changeKiro(db,root,row.id,{active:action.active,model:action.model,accountKey:action.accountKey,
            fullExecution:!!action.fullExecution,expectedRevision:kiro.revision,expectedAgyTurn:agy.turn});
        }
        mode=selection(frontdeskMode(db,root,row.id),kiroMode(db,root,row.id));
      }
      if (!confirmed) current = null;
      else if (!same || clickedToken)
        current = { hwnd:header.hwnd, epoch:header.epoch, pid:header.pid, started:header.started, id:row.id, root, ...revision, ...mode,
          models:mode.provider==="kiro" ? action.models ?? (same ? current.models : null) ?? [] : [], token:randomUUID() };
      let usage=null;
      try { if (confirmed && db) usage=kiroUsage(db,root,row.id); } catch { /* Optional metering. */ }
      return withHooks(root,{ available:true, ...(stale ? {stale:true} : {}),
        ...(route ? {canDock:header.canDock === true} : {}), readOnly:!confirmed, token:current?.token ?? "", ...shownMode(mode,current,usage,action.warning) });
    } catch { return unknown(failureLabel); } finally { db?.close(); }
  }
  inspect.close = () => {catalog?.close();catalog=undefined;current=null;};
  inspect.binding = () => current;
  return inspect;
}
