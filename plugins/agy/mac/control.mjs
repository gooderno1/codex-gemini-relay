// The cache, the registered checkout and the login job all use the same
// per-Codex-profile app. Keep account data and chat identifiers out of its files.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, link, lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { exec } from "../lib/process.mjs";

export const home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), ".codex"));
export const directory = path.join(home, "codex-agy-mac");
export const appName = "Codex Gemini Relay.app";
export const bundle = path.join(directory, appName);
export const binary = path.join(bundle, "Contents/MacOS/CodexGeminiRelay");
export const identifier = "io.github.gooderno1.codex-gemini-relay";
export const launchFile = path.join(directory, "launch.json");
const pidFile = path.join(directory, "board.pid");
const loaded = path.join(directory, "board.version");
const paused = path.join(directory, "paused");
const label = identifier + "." + createHash("sha256").update(home).digest("hex").slice(0, 12);
const agent = path.join(homedir(), "Library/LaunchAgents", label + ".plist");

export async function optionalFile(file) {
  try { return await readFile(file, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}

export async function savePrivate(file, data, replace = true) {
  const temp = file + "." + randomUUID();
  await writeFile(temp, data, { mode: 0o600, flag: "wx" });
  try {
    if (replace) await rename(temp, file);
    else await link(temp, file);
  } finally { await unlink(temp).catch(() => {}); }
}

export function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// LaunchAgents reads the plist at the next login. The helper checks that the
// plugin is still enabled and discovers its current cache before starting it.
function loginPlist(config) {
  const args = [config.CODEX_AGY_CARD_NODE, path.join(config.CODEX_AGY_ROOT, "scripts/start-installed-card.mjs"),
    config.CODEX_AGY_CODEX_BINARY];
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map(a => "<string>" + xml(a) + "</string>").join("")}</array>
<key>EnvironmentVariables</key><dict>
<key>CODEX_HOME</key><string>${xml(home)}</string>
<key>PATH</key><string>${xml(config.PATH)}</string>
</dict>
<key>RunAtLoad</key><true/>
<key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
`;
}

export async function loginItem(action = "login-status", config, previous) {
  const info = await lstat(agent).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (info && !info.isFile()) throw Error("登录项路径已被其他文件占用。");
  const existing = info && await readFile(agent, "utf8");
  if (info && existing !== loginPlist(previous ?? await readLaunch()))
    throw Error("同名登录项已有自定义内容，请检查后再试。");
  if (action === "login-status") return {login:!!info};
  if (action === "login-off") {
    if (info) await unlink(agent);
    return {login:false};
  }
  const content = loginPlist(config ?? await readLaunch());
  if (content !== existing) {
    await mkdir(path.dirname(agent), {recursive:true});
    await savePrivate(agent, content, !!info);
  }
  return {login:true};
}

export async function readLaunch() {
  const value = await optionalFile(launchFile);
  if (!value) throw Error("Mac 看板尚未安装，请在原安装目录运行 node scripts/install-mac.mjs install。");
  const config = JSON.parse(value);
  if (config.CODEX_AGY_MAC_DIR !== directory || config.CODEX_HOME !== home ||
      !path.isAbsolute(config.CODEX_AGY_ROOT) || !path.isAbsolute(config.CODEX_AGY_CARD_NODE) ||
      !path.isAbsolute(config.CODEX_AGY_CODEX_BINARY) ||
      (!config.CODEX_AGY_BINARY && !config.CODEX_AGY_KIRO_BINARY) ||
      (config.CODEX_AGY_BINARY && !path.isAbsolute(config.CODEX_AGY_BINARY)) ||
      (config.CODEX_AGY_KIRO_BINARY && !path.isAbsolute(config.CODEX_AGY_KIRO_BINARY)) ||
      !/^\d+\.\d+\.\d+$/.test(config.CODEX_AGY_RELEASE) || config.CODEX_AGY_QUOTA_WORKER !== "1") throw Error("看板启动配置不匹配，请重新安装。");
  return config;
}

// Match the executable rather than trusting a stale pid after logout or a crash.
export async function boardPid() {
  const pid = Number(await optionalFile(pidFile));
  if (!Number.isSafeInteger(pid) || pid < 2) return null;
  try {
    const {stdout} = await exec("/bin/ps", ["-ww", "-p", String(pid), "-o", "comm="], {timeout:2500});
    const command = stdout.trim();
    if (command === binary || await realpath(command) === await realpath(binary)) return pid;
  } catch { /* Already stopped, or no longer our app. */ }
  return null;
}

async function desktopStarted() {
  const {stdout} = await exec("/bin/ps", ["-ww", "-U", String(process.getuid()), "-o", "lstart=,comm="],
    {env:{...process.env, LC_ALL:"C"}, timeout:3500});
  const started = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*(.{24})\s+.*\/(Codex|ChatGPT)\.app\/Contents\/MacOS\/\2$/.exec(line);
    if (match && Number.isFinite(Date.parse(match[1]))) started.push(Date.parse(match[1]));
  }
  return started.length ? Math.min(...started) : null;
}

export async function startBoard(userSession = false, automatic = false) {
  if (automatic && process.env.CODEX_AGY_QUOTA_WORKER === "1") return;
  const current = await boardPid();
  if (current) {
    if (!automatic && !userSession) process.kill(current, "SIGUSR1");
    return {running:true, pid:current};
  }
  if (automatic) {
    const started = await desktopStarted();
    if (!started) return;
    const stop = await stat(paused).catch(() => null);
    if (stop && stop.mtimeMs >= started) return;
  }
  const config = await readLaunch();
  await access(binary);
  await unlink(paused).catch(error => { if (error.code !== "ENOENT") throw error; });
  const args = automatic ? ["--auto"] : userSession ? ["--session"] : [];
  const app = spawn(binary, args, {
    cwd:directory, detached:true, stdio:"ignore",
    env:{...process.env, ...config, CODEX_AGY_QUOTA_WORKER:"1"},
  });
  await new Promise((resolve, reject) => {
    app.once("spawn", resolve);
    app.once("error", reject);
  });
  app.unref();
  if (automatic) return;
  for (let i=0;i<50;i++) {
    await delay(100);
    const pid = await boardPid();
    if (pid) return {running:true, pid};
  }
  throw Error("未检测到 Mac 看板进程，请检查桌面会话及安装。");
}

async function stopBoard() {
  const pid = await boardPid();
  if (!pid) return {running:false};
  await savePrivate(paused, "");
  if (await boardPid() === pid) process.kill(pid, "SIGTERM");
  for (let i=0;i<50;i++) {
    await delay(100);
    if (await boardPid() !== pid) return {running:false};
  }
  throw Error("看板仍在退出，请稍后重试。");
}

export async function boardCommand(action, session = false) {
  if (action === "startup") action = "login-on";
  if (action === "remove-startup") action = "login-off";
  if (["login-on","login-off","login-status"].includes(action)) return loginItem(action);
  if (action === "stop") return stopBoard();
  if (action === "restart") await stopBoard();
  if (action === "start" || action === "restart") return startBoard(session);
  if (action === "status") {
    const pid = await boardPid();
    const config = (await optionalFile(launchFile)) == null ? null : await readLaunch();
    const installed = !!config && await access(binary).then(() => true, () => false);
    const loadedVersion = pid ? (await optionalFile(loaded))?.trim() || null : null;
    return {installed, version:config?.CODEX_AGY_RELEASE ?? null, loadedVersion, running:!!pid, pid, ...await loginItem()};
  }
  throw Error("使用 start、stop、restart、status、login-on、login-off 或 login-status");
}
