import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { executable, exec } from "../plugins/agy/lib/process.mjs";
import { compareVersions } from "../plugins/agy/lib/version.mjs";
import { hookStatus } from "../plugins/agy/lib/routing.mjs";
import { runtimeIssue } from "./runtime.mjs";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const market = "codex-agy-local";
const plugin = "agy@" + market;

export function latestRelease(refs) {
  let best;
  for (const line of refs.trim().split(/\r?\n/)) {
    const match = /^([0-9a-f]{40,64})\s+refs\/tags\/v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(line);
    if (match && (!best || compareVersions(match[2],best.version) > 0))
      best = {object:match[1], version:match[2]};
  }
  if (!best) throw Error("origin 尚无 vX.Y.Z 格式的正式版标签。");
  return best;
}

// The version comes from the network. A local Hook result is useful even offline.
export async function checkRelease(root, installed, readRelease, readHooks = hookStatus) {
  const [release, probe] = await Promise.allSettled([readRelease(), readHooks(root, undefined, true)]);
  const hooks = probe.status === "fulfilled" ? probe.value :
    {status:"unknown", hint:"未能读取安装目录的 Hooks，请重新检查。"};
  if (release.status === "rejected")
    return {installed, status:"error", message:release.reason.message, hooks};
  const latest = release.value.version;
  const comparison = compareVersions(installed, latest);
  return {installed, latest, status:comparison > 0 ? "ahead" : comparison === 0 ? "current" : "available", hooks};
}

// The installer can fail after the CLI has already replaced one or both
// plugins. Report the current registration independently of the failed step.
export async function failedInstall(result, latest, readInstalled, readHooks) {
  const step = result.steps?.find(s => ["failed","blocked"].includes(s.status));
  const message = "安装或验证未完成。" + (step ? " " + step.id + " · " + step.remedy : "请重新检查后重试。");
  const [registration, probe] = await Promise.allSettled([
    readInstalled(), result.hooks?.status && result.hooks.status !== "not_checked" ? result.hooks : readHooks()
  ]);
  return { status:"error", message, latest, installed:registration.value?.version ?? "—",
    hooks:probe.value ?? {status:"unknown", hint:"未能核验安装目录的 Hooks，请重新检查。"} };
}

// Only pass through unstaged notes outside the code, test and plugin trees.
// Keep the leading space in porcelain status and both sides of renames.
export function checkLocalChanges(changes, incoming) {
  const key = name => name.normalize("NFC").toLowerCase();
  const touched = new Set(incoming.split("\0").map(key));
  const blocked = [];
  for (const record of changes.split("\0")) {
    if (!record) continue;
    const status = record.slice(0,2), name = record.slice(3);
    const note = (!name.includes("/") || name.startsWith("docs/")) && /\.(md|txt)$/i.test(name);
    if ((status === " M" || status === "??") && note && !touched.has(key(name))) continue;
    blocked.push(name);
  }
  if (blocked.length) {
    const sample = blocked.slice(0,3).map(name => JSON.stringify(name)).join("、");
    throw Error(`为保留本地改动，已暂停更新。请先检查 ${sample}${blocked.length > 3 ? " 等文件" : ""}。在原安装目录运行 git status，处理后重试。`);
  }
}

// Both lock types are released by the OS when the owner exits unexpectedly.
async function lockCheckout(root) {
  if (process.platform === "darwin") {
    const {DatabaseSync} = await import("node:sqlite");
    const {stdout} = await exec("git", ["rev-parse", "--absolute-git-dir"], {cwd:root});
    const db = new DatabaseSync(path.join(stdout.trimEnd(), "codex-agy-update.sqlite"));
    try { db.exec("BEGIN IMMEDIATE"); }
    catch (err) {
      db.close();
      if (err.errcode === 5) throw Error("无法取得更新锁。请等待当前更新结束后重试。");
      throw err;
    }
    return db;
  }
  const key = createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0,24);
  const server = createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once("error", () => reject(Error("无法取得更新锁。请等待当前更新结束后重试。")));
    server.listen("\\\\.\\pipe\\codex-agy-update-" + key, resolve);
  });
  return server;
}

async function update(checkOnly, expectedVersion) {
  if (!checkOnly) {
    const issue = await runtimeIssue();
    if (issue) throw Error(issue);
  }
  const root = await realpath(checkout);
  const options = {cwd:root, windowsHide:true, maxBuffer:8 * 1024 * 1024};
  async function run(bin, args, failure, timeout) {
    try { return (await exec(bin,args,{...options,timeout})).stdout.trimEnd(); }
    catch { throw Error(failure); }
  }
  const git = (args, failure) => run("git", args, failure, 90000);
  const codex = executable("codex");
  const registry = async args => JSON.parse(await run(codex, ["plugin", ...args, "--json"], "读取 Codex 插件登记失败。", 30000));
  async function installed() {
    const {installed} = await registry(["list","--marketplace",market]);
    return installed.find(p => p.pluginId === plugin && p.installed);
  }
  const lock = checkOnly ? null : await lockCheckout(root);
  try {
    const {marketplaces} = await registry(["marketplace","list"]);
    const entry = marketplaces.find(m => m.name === market);
    if (!entry || path.relative(root, await realpath(entry.root)) !== "")
      throw Error("请从 Codex 已登记的原安装目录更新。可用 codex plugin marketplace list --json 查看目录。");
    const before = await installed();
    if (!before) throw Error("尚未安装 Relay 插件。请先运行 node scripts/install.mjs。");
    const readRelease = async () => {
      const top = await git(["rev-parse","--show-toplevel"], "原安装目录需要是 Git 克隆。请按安装指南检查来源。");
      if (path.relative(root,await realpath(top)) !== "") throw Error("安装目录与 Git 仓库根目录不一致。");
      const refs = await git(["ls-remote","--refs","--tags","origin","refs/tags/v*"], "无法读取 origin 的正式版标签，请检查网络和仓库地址后重试。");
      return latestRelease(refs);
    };
    if (checkOnly) return await checkRelease(root, before.version, readRelease);
    const release = await readRelease();
    if (expectedVersion && release.version !== expectedVersion)
      throw Error("最新正式版已变更，请重新检查后选择要安装的版本。");
    const comparison = compareVersions(before.version,release.version);
    const info = {installed:before.version, latest:release.version};
    if (comparison > 0) return {...info, status:"ahead", hooks:await hookStatus(root, undefined, true)};
    if (!before.enabled) throw Error("插件当前已停用。请先在 Codex 中确认是否启用，再更新。");

    const tag = "refs/tags/v" + release.version;
    await git(["fetch","--no-tags","origin",tag], "下载正式版失败，请稍后重试。");
    const fetched = await git(["rev-parse","FETCH_HEAD"], "无法核对下载的版本。");
    if (fetched !== release.object) throw Error("下载期间发布标签发生变化，请重新检查更新。");
    const target = await git(["rev-parse",fetched + "^{commit}"], "正式版标签没有指向提交。");
    for (const [file, name] of [["package.json","codex-gemini-relay"],["plugins/agy/.codex-plugin/plugin.json","agy"]]) {
      const manifest = JSON.parse(await git(["show",target + ":" + file], "正式版缺少安装清单。"));
      if (manifest.name !== name || manifest.version !== release.version) throw Error("标签与安装清单的版本不一致。");
    }
    const head = await git(["rev-parse","HEAD"], "无法读取当前提交。");
    const changes = await git(["status","--porcelain=v1","-z","--no-renames","--untracked-files=all"], "无法检查原安装目录。");
    if (changes) {
      const incoming = head === target ? "" : await git(["diff","--name-only","--no-renames","-z",head,target,"--"], "无法核对新版文件。");
      checkLocalChanges(changes, incoming);
    }
    if (head !== target) {
      const base = await git(["merge-base","HEAD",target], "安装仓库与发布版本没有共同历史。");
      if (base === target && comparison === 0)
        return {...info, status:"current", hooks:await hookStatus(root, undefined, true)};
      if (base !== head) throw Error("原安装仓库含有发布标签以外的提交，无法快进。请检查 git log。");
      await git(["merge","--ff-only","--no-autostash","--no-overwrite-ignore",target], "快进更新失败。请检查 git status 后重试。");
    }
    // Run the newly fetched installer in a fresh process. A retry also repairs
    // the install when the source advanced but registration or verification failed.
    let output;
    try { output = (await exec(process.execPath,["scripts/install.mjs","--json"],options)).stdout; }
    catch (error) { output = error.stdout; }
    let result;
    try { result = JSON.parse(output); } catch { throw Error("安装器未返回完整结果。请修复报错后重新运行更新。"); }
    if (!result.ok) return await failedInstall(result, release.version, installed, () => hookStatus(root, undefined, true));
    const after = await installed();
    if (!after?.enabled || after.version !== release.version || result.version !== release.version)
      throw Error("Codex 登记的版本与目标版本不一致。请重新运行更新。");
    let cardNotice;
    const overlay = path.join(root,"plugins","agy","overlay","overlay.mjs");
    const {command} = await import(pathToFileURL(overlay));
    const card = process.platform === "win32" ? await command().catch(() => null) : null;
    if (process.platform === "darwin") {
      const {boardCommand} = await import(pathToFileURL(path.join(root,"plugins/agy/mac/control.mjs")));
      const board = await boardCommand("status").catch(()=>null);
      if (board?.running && board.loadedVersion !== after.version)
        cardNotice = "新版已安装，重新启动看板后生效。";
      else if (!board?.installed)
        cardNotice = "原生看板尚未安装，请检查 macOS 版本和命令行工具。";
    }
    if (card && compareVersions(card.version, after.version) < 0) {
      try {
        const output = await run(process.execPath,[overlay,"start",...(card.lifetime==="windows-session"?["--session"]:[])],"额度卡重载失败。",30000);
        if (JSON.parse(output).version !== after.version) throw Error();
      } catch { cardNotice = "组件尚未切换，可在原安装目录运行 npm run quota:card -- start 重试。"; }
    }
    return {...info, previous:before.version, installed:after.version, status:comparison === 0 ? "current" : "updated",
      clients:result.clients, hooks:result.hooks, cardNotice};
  } finally { lock?.close(); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  try {
    const target = args.find(a => /^--expected-version=\d+\.\d+\.\d+$/.test(a));
    if (args.some(a => a !== target && !["--check","--json"].includes(a))) throw Error("可用参数为 --check、--json 和 --expected-version=X.Y.Z。");
    if (!json) console.log("正在检查 Codex Gemini Relay 正式版…");
    const result = await update(args.includes("--check"), target?.split("=")[1]);
    if (result.status === "error") process.exitCode = 1;
    if (json) console.log(JSON.stringify(result));
    else {
      const labels = {current:"已是最新正式版", ahead:"本机版本高于已发布版本", available:"有更新可用", updated:"更新成功"};
      if (result.status === "error") {
        console.log(result.message);
        if (result.latest) console.log("Codex 登记版本 " + result.installed + "，目标版本 " + result.latest + "。");
      }
      else console.log(labels[result.status] + "。已安装 " + result.installed + "，最新正式版 " + result.latest + "。");
      if (result.status === "updated") console.log("在 Codex 选择「文件 → 新建窗口」加载新版。");
      if (result.clients?.agy === "blocked") console.log("agy 的订阅配置未通过检查，启用 agy 前请核对超额计费和 API 环境。");
      if (result.hooks) console.log("安装目录 Hooks · " + (result.hooks.hint || "三项已就绪。"));
      if (result.cardNotice) console.log(result.cardNotice);
    }
  } catch (error) {
    const message = error.message;
    console.log(json ? JSON.stringify({status:"error", message}) : "更新未完成：" + message);
    process.exitCode = 1;
  }
}
