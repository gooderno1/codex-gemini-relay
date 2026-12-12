import net from "node:net";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, link, readFile, unlink, rmdir, access } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { exec, executable as cliExecutable } from "../lib/process.mjs";
import { quotas } from "../lib/quota.mjs";
import { displayQuota } from "./format.mjs";
import { cardModes } from "./chat-mode.mjs";
import { compareVersions, version } from "../lib/version.mjs";

const entry = fileURLToPath(import.meta.url);
const directory = path.dirname(entry);
const sources = ["QuotaCard.cs", "SourcesPanel.cs", "ChatSurface.cs", "PluginUpdateForm.cs"].map(name => path.join(directory, name));
const cache = path.join(process.env.LOCALAPPDATA || homedir(), "codex-agy", "overlay");
const pipeKey = createHash("sha256").update(homedir().toLowerCase()).digest("hex").slice(0, 20);
const pipe = "\\\\.\\pipe\\codex-agy-quota-" + pipeKey;

export async function command(action = "status") {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipe);
    let reply = "";
    socket.setTimeout(1800, () => socket.destroy(new Error("额度卡响应超时")));
    socket.on("connect", () => socket.write(action + "\n"));
    socket.on("error", reject);
    socket.on("data", (chunk) => { reply += chunk; });
    socket.on("end", () => {
      try { resolve(JSON.parse(reply)); } catch (e) { reject(e); }
    });
  });
}

// Every plugin host may initialize concurrently. Only the worker owning the
// per-user pipe compiles or creates a window.
export async function startOverlay(userSession = false) {
  if (process.platform !== "win32" || process.env.CODEX_AGY_QUOTA_WORKER === "1") return;
  try {
    const existing = await command();
    const order = compareVersions(existing.version, version);
    if (order > 0 || (order === 0 && (!userSession || existing.lifetime === "windows-session"))) return;
    // A transient tool host must not replace a companion owned by the signed-in desktop user.
    if (!userSession && existing.lifetime === "windows-session") return;
    await command("stop");
    for (let n = 0; n < 16; n++) {
      await delay(125);
      try { await command(); } catch { break; }
    }
  } catch { /* no worker yet */ }
  const worker = spawn(process.execPath, [entry, "run", ...(userSession ? ["--session"] : [])], {
    cwd: directory, windowsHide: true, detached: true, stdio: "ignore",
    env: { ...process.env, CODEX_AGY_QUOTA_WORKER: "1" },
  });
  worker.on("error", () => {});
  worker.unref();
}

async function executable() {
  const hash = createHash("sha256");
  for (const source of sources) hash.update(await readFile(source)).update("\0");
  const digest = hash.digest("hex").slice(0, 16);
  await mkdir(cache, { recursive: true });
  const exe = path.join(cache, "QuotaCard-" + digest + ".exe");
  try { await access(exe); return exe; } catch { /* first launch of this build */ }
  const temp = await mkdtemp(path.join(cache, "build-"));
  const compiled = path.join(temp, "QuotaCard.exe");
  try {
    const framework = path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
    await exec(path.join(framework, "csc.exe"), ["/nologo", "/target:winexe", "/optimize+", "/codepage:65001",
      "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll",
      "/reference:System.Web.Extensions.dll", "/lib:" + path.join(framework, "WPF"),
      "/reference:WindowsBase.dll,UIAutomationTypes.dll,UIAutomationClient.dll", "/out:" + compiled, ...sources],
      { windowsHide: true, timeout: 35000 });
    try { await link(compiled, exe); } catch (e) { if (e.code !== "EEXIST") throw e; }
    return exe;
  } finally {
    await unlink(compiled).catch(error => { if (error.code !== "ENOENT") throw error; });
    await rmdir(temp);
  }
}

async function serve(userSession) {
  let gui, fetching = false, lastResult, quitting = false;
  const captures = new Set();
  const lifetime = userSession ? "windows-session" : "plugin";
  let state = { version, lifetime, mode: "starting" };
  const server = net.createServer(socket => {
    socket.setTimeout(3000, () => socket.destroy());
    socket.on("error", () => {});
    socket.once("data", chunk => {
      const action = chunk.toString().trim();
      if (action === "status") socket.end(JSON.stringify(state));
      else if (action === "stop") { socket.end('{"stopping":true}'); finish(); }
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
    gui?.stdin.end();
    server.close();
  }
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(pipe, resolve);
    });
  } catch (error) {
    if (["EADDRINUSE", "EACCES"].includes(error.code)) return;
    throw error;
  }
  try {
    const exe = await executable();
    if (quitting) return;
    let codexPath = "";
    try { codexPath = cliExecutable("codex"); } catch { /* The update dialog reports a missing CLI. */ }
    gui = spawn(exe, userSession ? ["--session"] : [], { cwd: directory, windowsHide: false, stdio: ["pipe", "pipe", "ignore"],
      env: {...process.env, CODEX_AGY_CARD_NODE:process.execPath, CODEX_AGY_CARD_CODEX:codexPath} });
    gui.stdin.on("error", () => {});
    gui.on("error", err => { state = { version, mode: "error", detail: err.message }; finish(); });
    gui.on("exit", finish);
    const send = data => { if (!quitting && gui.stdin.writable) gui.stdin.write(JSON.stringify(data) + "\n"); };
    const lines = createInterface({ input: gui.stdout });
    const inspectMode = cardModes();
    let modeUpdates = Promise.resolve();
    lines.on("line", async line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.kind === "chat-mode") {
        modeUpdates = modeUpdates.then(async () => {
          const cardMode = await inspectMode(event.header,event.clickedToken,event.control);
          send({sequence:event.sequence,cardMode});
        }).catch(() => send({sequence:event.sequence,cardMode:{available:false}}));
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
  if (process.platform !== "win32")
    throw Error("桌面浮动额度卡仅支持 Windows。请运行 npm run quota:panel，打开终端显示的本机地址。");
  const userSession = process.argv.includes("--session");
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
      if (state.mode !== "starting" && (!userSession || state.lifetime === "windows-session")) {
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
