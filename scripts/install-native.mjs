import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { materialize, windowsRuntime, scope } from "../plugins/agy/lib/windows.mjs";
import { exec } from "../plugins/agy/lib/process.mjs";
import { version } from "../plugins/agy/lib/version.mjs";
import { prepareLegacyUpgrade, workerPackage } from "./native-worker.mjs";

const source = fileURLToPath(new URL("../plugins/agy/",import.meta.url));
const plugin = path.join(process.env.CODEX_HOME || path.join(homedir(),".codex"),"plugins/cache/codex-agy-local/agy",version);
const runtime = path.join(process.env.LOCALAPPDATA || homedir(),"codex-agy","runtime");
export const prepareLegacy = warn => prepareLegacyUpgrade(path.dirname(plugin),runtime,scope,source,warn);
const json = async file => JSON.parse(await readFile(file,"utf8"));
const target = path.join(plugin,".mcp.json");
const options = {windowsHide:true,timeout:10000};
export async function nativeStatus() {
  try {
    const {command,args}=(await json(target)).mcpServers["agy-local"];
    if (args[0]!=="--mcp" || args[1]!==process.execPath || args[2]!==await workerPackage(source,runtime) || args[4]!==scope ||
        (await json(args[3])).initialize.serverInfo.version!==version) return "needed";
    if (!(await readFile(command)).equals(await readFile(path.join(source,"native/relay-x64.exe")))) return "needed";
    return "ready";
  } catch { return "needed"; }
}

// Adapt only a registered plugin's own stock manifest. Source and macOS use
// the portable entry. No writes to config.toml, hook trust or host permissions.
export async function prepareWindows() {
  if (process.platform!=="win32") return;
  if (!path.isAbsolute(plugin)) throw Error("Use an absolute CODEX_HOME");
  const config = await json(path.join(source,".mcp.json"));
  const active = await json(target);
  const old = active.mcpServers?.["agy-local"];
  const entry = config.mcpServers["agy-local"];
  if (old?.args?.[0]==="--mcp" && /^Relay-[a-f0-9]{24}\.exe$/i.test(path.basename(old.command))) {
    old.command=entry.command; old.args=entry.args;
  }
  if (JSON.stringify(active)!==JSON.stringify(config)) throw Error("Custom plugin configuration, kept intact");
  const manifest = await json(path.join(plugin,".codex-plugin/plugin.json"));
  if (manifest.name!=="agy"||manifest.version!==version) throw Error("Cached version does not match installer");
  const binary = await windowsRuntime(source);
  await exec(binary,["--check"],options);
  const worker = await workerPackage(source,runtime,true);
  const {stdout} = await exec(process.execPath,["--no-warnings",path.join(worker,"server.mjs"),"--native-catalog"],options);
  const catalog = JSON.parse(stdout);
  if (catalog.initialize.serverInfo.version!==version || catalog["tools/list"].tools.length!==7) throw Error("Unexpected tool catalog");
  entry.command=binary;
  entry.args=["--mcp",process.execPath,worker,await materialize("Tools",".json",Buffer.from(stdout)),scope];
  const next = JSON.stringify(config,null,2)+"\n";
  if (await readFile(target,"utf8")===next) return;
  const temp = target+"."+randomUUID();
  await writeFile(temp,next,{flag:"wx"});
  try { await rename(temp,target); }
  catch (error) { await unlink(temp); throw error; }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)
  await prepareWindows();
