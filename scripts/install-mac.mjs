import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { homedir, release } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exec, executable } from "../plugins/agy/lib/process.mjs";
import { kiroExecutable } from "../plugins/agy/lib/kiro-runtime.mjs";
import { version } from "../plugins/agy/lib/version.mjs";
import {
  appName, binary, boardCommand, bundle, directory, home, identifier, launchFile,
  loginItem, optionalFile, readLaunch, savePrivate, xml,
} from "../plugins/agy/mac/control.mjs";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const source = path.join(root, "plugins/agy/mac");
const icon = path.join(root, "plugins/agy/assets/relay.png");
const helperSource = path.join(root, "plugins/agy/lib/MacTools.swift");
const helperDir = path.join(directory, "helpers", version);
const helper = path.join(helperDir, "MacTools");
const relativeStamp = "Contents/Resources/build.json";
const buildStamp = path.join(bundle, relativeStamp);

const clientBinaries = { CODEX_AGY_BINARY: "agy", CODEX_AGY_KIRO_BINARY: "kiro-cli" };

export function launchConfig(resolve = name => name === "kiro-cli" ? kiroExecutable() : executable(name)) {
  const codex = resolve("codex");
  const clients = {};
  for (const [key, name] of Object.entries(clientBinaries)) {
    try { clients[key] = resolve(name); } catch { /* Independent optional clients. */ }
  }
  if (!Object.keys(clients).length) throw Error("请先安装 Antigravity CLI 或 Kiro CLI。");
  const bins = [process.execPath, codex, ...Object.values(clients)].map(file => path.dirname(file));
  return {
    HOME:homedir(), CODEX_HOME:home, CODEX_AGY_ROOT:root,
    CODEX_AGY_CARD_NODE:process.execPath, CODEX_AGY_MAC_DIR:directory,
    CODEX_AGY_CODEX_BINARY:codex, ...clients,
    CODEX_AGY_RELEASE:version, CODEX_AGY_QUOTA_WORKER:"1",
    PATH:[...new Set([...bins, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":"),
  };
}

// Avoid touching the system swiftc shim unless Command Line Tools are present.
// Invoking an unconfigured shim can display the install dialog during --check.
async function swiftCompiler() {
  try {
    const developer = process.env.DEVELOPER_DIR || (await exec("/usr/bin/xcode-select", ["-p"])).stdout.trim();
    const base = developer.endsWith(".app") ? path.join(developer, "Contents/Developer") : developer;
    for (const location of ["usr/bin/swiftc", "Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc"]) {
      const candidate = path.join(base, location);
      if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate;
    }
  } catch { /* The CLI and the web quota panel can still be used. */ }
  return null;
}

async function inputs() {
  const sources = (await readdir(source)).filter(file => file.endsWith(".swift")).sort().map(file => path.join(source, file));
  if (!sources.includes(path.join(source, "main.swift"))) throw Error("缺少 Mac 看板入口 main.swift。");
  const hash = createHash("sha256").update(version).update(process.arch);
  for (const file of [...sources, helperSource, icon, fileURLToPath(import.meta.url)])
    hash.update(path.basename(file)).update("\0").update(await readFile(file)).update("\0");
  return {sources, digest:hash.digest("hex")};
}

async function ownedBundle() {
  const info = await lstat(bundle).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!info) return null;
  if (!info.isDirectory()) throw Error("看板安装路径已被占用。");
  const stamp = JSON.parse(await optionalFile(buildStamp) ?? "null");
  if (stamp?.identifier !== identifier) throw Error("同名应用并非本安装器管理，已保留原文件。");
  return stamp;
}

async function existingConfig(stamp, config) {
  const previous = await optionalFile(launchFile);
  if (previous !== null) {
    const parsed = await readLaunch();
    if (!stamp || Object.keys(parsed).some(key => !Object.hasOwn(config,key) && !Object.hasOwn(clientBinaries,key)))
      throw Error("已有自定义启动配置，已保留原文件。");
  }
  const tool = await lstat(helper).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (tool && (!stamp || !tool.isFile())) throw Error("文件助手路径已被占用。");
  return previous;
}

async function bothInstalled() {
  return Promise.all([binary,helper].map(file => access(file, constants.X_OK))).then(() => true, () => false);
}

export async function macBoardStatus() {
  if (Number(release().split(".")[0]) < 22) return "unsupported";
  const stamp = await ownedBundle();
  const config = launchConfig();
  const existing = await existingConfig(stamp,config);
  await loginItem();
  if (stamp?.version === version && stamp.digest === (await inputs()).digest &&
      await bothInstalled()) {
    if (existing && JSON.stringify(JSON.parse(existing)) === JSON.stringify(config)) return "ready";
    return "needed";
  }
  return await swiftCompiler() ? "needed" : stamp ? "upgrade-needs-compiler" : "no-compiler";
}

async function buildIcon(stage, resources) {
  const iconset = path.join(stage, "Relay.iconset");
  await mkdir(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      const name = "icon_" + size + "x" + size + (scale === 2 ? "@2x" : "") + ".png";
      await exec("/usr/bin/sips", ["-z", pixels, pixels, icon, "--out", path.join(iconset, name)]);
    }
  }
  await exec("/usr/bin/iconutil", ["-c", "icns", "-o", path.join(resources,"Relay.icns"), iconset]);
  await copyFile(icon, path.join(resources,"relay.png"));
}

async function compile(stage, app, input) {
  const compiler = await swiftCompiler();
  if (!compiler) throw Error("请输入 xcode-select --install 安装命令行工具，再重试安装 Mac 看板。");
  const resources = path.join(app, "Contents/Resources");
  const executableDir = path.join(app, "Contents/MacOS");
  await mkdir(executableDir, {recursive:true});
  await mkdir(resources);
  const name = path.basename(binary);
  const strings = {
    CFBundleIdentifier:identifier, CFBundleName:"Codex Gemini Relay", CFBundlePackageType:"APPL",
    CFBundleExecutable:name, CFBundleShortVersionString:version, CFBundleVersion:version,
    CFBundleIconFile:"Relay.icns", LSMinimumSystemVersion:"13.0",
  };
  const fields = Object.entries(strings).map(([key,value]) => "<key>" + key + "</key><string>" + xml(value) + "</string>");
  await writeFile(path.join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
${fields.join("\n")}
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`);
  await writeFile(path.join(app,relativeStamp), JSON.stringify({identifier, version, digest:input.digest}));
  await buildIcon(stage,resources);
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  const sdk = (await exec("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"])).stdout.trim();
  const flags = ["-swift-version", "5", "-O", "-sdk", sdk, "-target", arch + "-apple-macosx13.0"];
  await exec(compiler, [...flags, "-framework", "AppKit", ...input.sources, "-o", path.join(executableDir, name)], {timeout:180000});
  await exec(compiler, [...flags, helperSource, "-o", path.join(stage, "MacTools")], {timeout:120000});
  await exec("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", app]);
  await exec("/usr/bin/codesign", ["--verify", "--strict", app]);
}

export async function installBoard(build = compile) {
  if (Number(release().split(".")[0]) < 22) throw Error("原生看板需要 macOS 13 或更高版本。");
  const config = launchConfig();
  const input = await inputs();
  const old = await ownedBundle();
  const rebuild = old?.digest !== input.digest || !await bothInstalled();
  const previousConfig = await existingConfig(old, config);
  const login = (await loginItem()).login;
  await mkdir(directory, {recursive:true,mode:0o700});
  const stage = await mkdtemp(path.join(directory, ".build-"));
  const candidate = path.join(stage, appName);
  const backup = path.join(stage, "previous.app");
  const priorTool = path.join(stage, "previous-tool");
  let backedUp = false, replaced = false, configured = false, committed = false;
  let savedHelper = false, replacedHelper = false;
  try {
    if (rebuild) {
      await build(stage, candidate, input);
      if ((await ownedBundle())?.digest !== old?.digest) throw Error("看板安装已变更，请重试。");
      await mkdir(helperDir, {recursive:true,mode:0o700});
      try { await link(helper, priorTool); savedHelper = true; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (old) { await rename(bundle, backup); backedUp = true; }
      await rename(candidate, bundle);
      replaced = true;
      await rename(path.join(stage, "MacTools"), helper);
      replacedHelper = true;
    }
    await savePrivate(launchFile, JSON.stringify(config, null, 2) + "\n");
    configured = true;
    if (login) await loginItem("login-on",config,JSON.parse(previousConfig));
    committed = true;
  } catch (error) {
    if (replaced) await rename(bundle, candidate);
    if (backedUp) { await rename(backup, bundle); backedUp = false; }
    if (replacedHelper) {
      if (savedHelper) await rename(priorTool, helper);
      else await unlink(helper);
      replacedHelper = false;
    }
    if (configured) {
      if (previousConfig !== null) await savePrivate(launchFile,previousConfig);
      else await unlink(launchFile);
    }
    throw error;
  } finally {
    // Keep a backup if restoring it failed.
    if (committed || (!backedUp && !replacedHelper)) await rm(stage, {recursive:true,force:true});
  }
  return {installed:true, version, login};
}

async function uninstallBoard() {
  const owned = await ownedBundle();
  const previous = await optionalFile(launchFile);
  if (previous !== null) {
    if (!owned) throw Error("已有自定义启动配置，已保留原文件。");
    await readLaunch();
  }
  await loginItem();
  await boardCommand("stop");
  await loginItem("login-off");
  if (owned) {
    await rm(bundle, {recursive:true});
    if (/^\d+\.\d+\.\d+$/.test(owned.version))
      await rm(path.join(directory,"helpers",owned.version,"MacTools"), {force:true});
  }
  if (owned) for (const file of [launchFile,path.join(directory,"paused"),path.join(directory,"board.pid"),path.join(directory,"board.version")]) {
    await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
  return {installed:false,running:false,login:false};
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.platform !== "darwin") throw Error("需要在 macOS 运行此入口。");
    const action = process.argv[2] ?? "install";
    let result;
    if (action === "install") result = await installBoard();
    else if (action === "uninstall") result = await uninstallBoard();
    else result = await boardCommand(action, process.argv.includes("--session"));
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
