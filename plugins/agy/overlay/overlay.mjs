import net from "node:net";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, link, readFile, unlink, rmdir, access } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { watch } from "node:fs";
import { recognitionQueue } from "./recognition.mjs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { exec, executable as cliExecutable } from "../lib/process.mjs";
import { quotas } from "../lib/quota.mjs";
import { displayQuota } from "./format.mjs";
import { cardModes, watchRoutes } from "./chat-mode.mjs";
import { compareVersions, version } from "../lib/version.mjs";
import { windowsRuntime, scope as pipeKey } from "../lib/windows.mjs";

const entry = fileURLToPath(import.meta.url);
const directory = path.dirname(entry);
const productIcon = path.join(directory,"../assets/relay.ico");
const sources = ["QuotaCard.cs", "SourcesPanel.cs", "ChatSurface.cs", "PluginUpdateForm.cs", "HeaderReader.cs", "TrayHost.cs", "DetachedCard.cs", "WindowSettings.cs", "RelayDialog.cs", "NativeView.cs"].map(name => path.join(directory, name));
const cache = path.join(process.env.LOCALAPPDATA || homedir(), "codex-agy", "overlay");
const pipe = "\\\\.\\pipe\\codex-agy-quota-" + pipeKey;

let session;
async function sessionPipe() {
  if (!session) {
    session = process.env.CODEX_AGY_SESSION_ID;
    if (!session) {
      const ps = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
      session = (await exec(ps, ["-NoProfile","-NonInteractive","-Command","[Diagnostics.Process]::GetCurrentProcess().SessionId"],
        {windowsHide:true,timeout:8000})).stdout.trim();
    }
    if (!/^\d+$/.test(session)) throw Error("无法确定当前 Windows 会话。");
  }
  return pipe + "-" + session;
}
export async function command(action = "status") {
  if (process.platform === "darwin") {
    const {boardCommand} = await import("../mac/control.mjs");
    return boardCommand(action);
  }
  const target = await sessionPipe();
  try { return await request(target,action); } catch (error) {
    // Even a blocked or missing Node worker must not prevent an update.
    // Prefer this session's native owner over the old user-wide v0.5.x pipe.
    if (["status","stop"].includes(action) &&
        await access(path.join(cache,"tray-"+session+".json")).then(()=>true,()=>false)) {
      const binary=await executable();
      const {stdout}=await exec(binary,["--tray-status"],{windowsHide:true,timeout:3000});
      if (stdout.trim()) {
        if (action==="status") return JSON.parse(stdout);
        await exec(binary,["--stop-tray"],{windowsHide:true,timeout:3000});
        return {stopping:true};
      }
    }
    if (error.code !== "ENOENT") throw error;
    return request(pipe,action);
  }
}
function request(pipe, action) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipe);
    let reply = "";
    socket.setTimeout(1800, () => socket.destroy(new Error("额度卡响应超时")));
    socket.on("connect", () => socket.write(action + "\n"));
    socket.on("error", error => {
      // A Windows pipe server can disconnect as soon as its reply was read.
      if (error.code === "EPIPE" && reply) {
        try { resolve(JSON.parse(reply)); return; } catch { /* incomplete reply */ }
      }
      reject(error);
    });
    socket.on("data", (chunk) => { reply += chunk; });
    socket.on("end", () => {
      try { resolve(JSON.parse(reply)); } catch (e) { reject(e); }
    });
  });
}

function environment() {
  let codexPath = "";
  try { codexPath = cliExecutable("codex"); } catch { /* U1 reports unavailable dependencies */ }
  return {...process.env, CODEX_AGY_QUOTA_WORKER:"1", CODEX_AGY_CARD_NODE:process.execPath,
    CODEX_AGY_CARD_CODEX:codexPath, CODEX_AGY_ENTRY:entry, CODEX_AGY_RELEASE:version};
}

// The signed-in session owns the tray, which can survive a broken card or a
// missing plugin cache. Build a candidate before retiring the previous owner.
export async function startOverlay(userSession = false, automatic = false) {
  if (process.platform === "darwin") {
    const {startBoard} = await import("../mac/control.mjs");
    return startBoard(userSession, automatic);
  }
  if (process.platform !== "win32" || process.env.CODEX_AGY_QUOTA_WORKER === "1") return;
  const existing = await command().catch(()=>null);
  if (existing) {
    const order = compareVersions(existing.version,version);
    if (order > 0 || (!order && (!userSession || existing.lifetime === "windows-session"))) return;
    if (automatic && existing.lifetime === "windows-session") return;
    userSession ||= existing.lifetime === "windows-session";
  }
  const exe = await executable();
  const env = environment();
  const native = await windowsRuntime();
  await exec(native,["--check"],{env,windowsHide:true,timeout:4000});
  if (existing) {
    await exec(exe,["--self-test"],{env,windowsHide:true,timeout:18000});
    await command("stop");
    for (let i=0;i<28;i++) {
      await delay(125);
      try { await command(); } catch { break; }
    }
  }
  env.CODEX_AGY_CARD_EXE=exe;
  env.CODEX_AGY_SCOPE=pipeKey;
  env.CODEX_AGY_PIPE=await sessionPipe();
  env.CODEX_AGY_HOME=process.env.CODEX_HOME || path.join(homedir(),".codex");
  env.CODEX_AGY_LOGS=path.join(homedir(),"AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/Codex/Logs");
  const args = ["--tray"];
  if (userSession) args.push("--session");
  if (automatic) args.push("--auto");
  const tray = spawn(native,args,{cwd:cache,windowsHide:true,detached:true,stdio:"ignore",env});
  tray.on("error",()=>{});
  tray.unref();
}

export async function executable() {
  const hash = createHash("sha256");
  for (const source of sources) hash.update(await readFile(source)).update("\0");
  hash.update(await readFile(productIcon)).update("\0");
  const login = await readFile(path.join(directory,"login.mjs"));
  hash.update(login).update(version);
  const digest = hash.digest("hex").slice(0, 16);
  await mkdir(cache, { recursive: true });
  const exe = path.join(cache, "QuotaCard-" + digest + ".exe");
  const bootstrap = exe.replace(/\.exe$/, ".mjs");
  try { await access(exe); await access(bootstrap); return exe; } catch { /* first launch of this build */ }
  const temp = await mkdtemp(path.join(cache, "build-"));
  const compiled = path.join(temp, "QuotaCard.exe");
  try {
    const framework = path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
    await exec(path.join(framework, "csc.exe"), ["/nologo", "/target:winexe", "/optimize+", "/codepage:65001",
      "/win32icon:" + productIcon,
      "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll",
      "/reference:System.Web.Extensions.dll", "/lib:" + path.join(framework, "WPF"),
      "/reference:WindowsBase.dll,UIAutomationTypes.dll,UIAutomationClient.dll", "/out:" + compiled, ...sources],
      { windowsHide: true, timeout: 35000 });
    const module = path.join(temp, "login.mjs");
    const {writeFile} = await import("node:fs/promises");
    await writeFile(module,login);
    try { await link(module,bootstrap); } catch(e) { if(e.code!=="EEXIST") throw e; }
    finally { await unlink(module); }
    try { await link(compiled, exe); } catch (e) { if (e.code !== "EEXIST") throw e; }
    return exe;
  } finally {
    await unlink(compiled).catch(error => { if (error.code !== "ENOENT") throw error; });
    await rmdir(temp);
  }
}

export async function serve(userSession) {
  const owner = message => process.stdout.write(JSON.stringify(message)+"\n");
  const localPipe = await sessionPipe();
  let watcher, invalidateTimer, heartbeat, routeEvents, inspect;
  let lastPulse = Date.now();
  let gui, fetching = false, lastResult, quitting = false;
  const captures = new Set();
  let lifetime = userSession ? "windows-session" : "plugin";
  let state = { version, lifetime, mode: "starting" };
  const server = net.createServer(socket => {
    socket.setTimeout(3000, () => socket.destroy());
    socket.on("error", () => {});
    socket.once("data", chunk => {
      const action = chunk.toString().trim();
      if (action === "status") socket.end(JSON.stringify({...state,lifetime,trayPid:process.ppid,cardPid:gui?.pid}));
      else if (action === "stop") { socket.end('{"stopping":true}'); owner({kind:"stop"}); finish(); }
      else if (action === "snapshot" && state.mode === "visible" && state.paintedAt && gui?.stdin.writable) {
        captures.add(socket);
        socket.once("close", () => captures.delete(socket));
        gui.stdin.write('{"capture":true}\n');
      }
      else socket.end('{"error":"unknown command"}');
    });
  });
  function finish() {
    if (quitting) return;
    quitting = true;
    clearInterval(heartbeat);
    routeEvents?.close();
    inspect?.close();
    clearTimeout(invalidateTimer);
    watcher?.close();
    gui?.stdin.end();
    if (gui?.exitCode===null) setTimeout(()=>gui.kill(),1500).unref();
    process.stdin.destroy();
    server.close();
  }
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(localPipe, resolve);
    });
  } catch (error) {
    if (["EADDRINUSE", "EACCES"].includes(error.code)) return;
    throw error;
  }
  try {
    const exe = process.env.CODEX_AGY_CARD_EXE || await executable();
    if (quitting) return;
    let codexPath = "";
    try { codexPath = cliExecutable("codex"); } catch { /* The update dialog reports a missing CLI. */ }
    gui = spawn(exe, ["--session","--managed"], { cwd: directory, windowsHide: false, stdio: ["pipe", "pipe", "ignore"],
      env: {...process.env, CODEX_AGY_CARD_NODE:process.execPath, CODEX_AGY_CARD_CODEX:codexPath} });
    gui.stdin.on("error", () => {});
    gui.on("error", err => { state = { version, mode: "error", detail: err.message }; finish(); });
    gui.on("exit", finish);
    const send = data => { if (!quitting && gui.stdin.writable) gui.stdin.write(JSON.stringify(data) + "\n"); };
    const lines = createInterface({ input: gui.stdout });
    routeEvents=watchRoutes(()=>send({invalidate:true,routeChanged:true}));
    inspect=cardModes({readRoutes:routeEvents.routes});
    const enqueue = recognitionQueue(inspect,send);
    const control = createInterface({input:process.stdin});
    control.on("close",finish);
    control.on("line",line=>{
      try {
        const data=JSON.parse(line);
        if (data.quit) {finish();return;}
        if (data.settings) lifetime=data.settings.resident?"windows-session":"plugin";
        send(data);
      } catch { /* ignore incomplete control record */ }
    });
    // Do not block or re-scan the database on every keystroke. Wake a
    // foreground read when the first turn / rename is recorded.
    try {
      watcher=watch(process.env.CODEX_HOME || path.join(homedir(),".codex"),(_,file)=>{
        if (file!=="session_index.jsonl" || invalidateTimer) return;
        invalidateTimer=setTimeout(()=>{invalidateTimer=null;send({invalidate:true});},65);
      });
      watcher.on("error",()=>watcher.close());
    } catch { /* header events and poll fallback */ }
    owner({kind:"worker", pid:gui.pid});
    heartbeat=setInterval(()=>{
      if (Date.now()-lastPulse>12500) { owner({kind:"unresponsive"}); clearInterval(heartbeat); }
      else send({ping:true});
    },3000);
    lines.on("line", async line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      lastPulse=Date.now();
      if (event.kind === "chat-mode" || event.kind === "cancel-read") {
        enqueue(event);
      } else if (["dock","position","ready","hidden","error","stale","window-command"].includes(event.kind)) {
        owner(event);
      } else if (event.kind === "window") {
        const { kind, ...window } = event;
        state = { version, lifetime, ...window, data: lastResult };
      } else if (event.kind === "capture") {
        for (const socket of captures) socket.end(JSON.stringify({ file: event.saved ? path.join(cache, "quota-card.png") : null }));
        captures.clear();
      } else if (event.kind === "refresh" && !fetching) {
        fetching = true;
        try {
          lastResult = displayQuota(await quotas(directory));
          state.data = lastResult;
          send(lastResult);
        } catch {
          lastResult = displayQuota({ checkedAt: new Date().toISOString(),
            providers: ["agy","Codex"].map(name => ({ name, error: "刷新失败，稍后重试" })) });
          state.data = lastResult;
          send(lastResult);
        } finally { fetching = false; }
      }
    });
  } catch (e) {
    state = { version, mode: "error", detail: (e.stdout || e.message).slice(0, 1400) };
    await delay(5000);
    finish();
    throw e;
  }
}

async function main(action) {
  if (process.platform === "darwin") {
    if (action === "auto") return startOverlay(false, true);
    const {boardCommand} = await import("../mac/control.mjs");
    console.log(JSON.stringify(await boardCommand(action, process.argv.includes("--session"))));
    return;
  }
  if (process.platform !== "win32")
    throw Error("桌面额度卡支持 Windows 和 macOS。请运行 node scripts/quota-panel.mjs 查看网页额度。");
  const userSession = process.argv.includes("--session");
  if (action === "startup" || action === "remove-startup") {
    await exec(await executable(),["--"+action],{env:environment(),windowsHide:true,timeout:30000});
    return;
  }
  if (action === "auto") { await startOverlay(false,true); return; }
  if (action === "run") { await serve(userSession); return; }
  if (action === "self-test") {
    const output = await exec(await executable(), ["--self-test"], { windowsHide: true, timeout: 15000 });
    console.log(output.stdout.trim());
    return;
  }
  if (action === "start") {
    await startOverlay(userSession);
    for (let i = 0; i < 75; i++) {
      await delay(250);
      let state;
      try { state = await command(); } catch { continue; }
      if (state.mode === "error") throw new Error(state.detail);
      if (state.mode !== "tray-only" && state.mode !== "starting" && (!userSession || state.lifetime === "windows-session")) {
        console.log(JSON.stringify(state)); return;
      }
    }
    throw new Error("未检测到桌面额度卡。请在打开 Windows Codex 时重试。");
  }
  if (!["stop", "status", "snapshot"].includes(action)) throw new Error("使用 start、status、stop、snapshot 或 self-test");
  console.log(JSON.stringify(await command(action)));
}
if (process.argv[1] && path.resolve(process.argv[1]) === entry) {
  main(process.argv[2] || "start").catch(e => { console.error(e.message); process.exitCode = 1; });
}
