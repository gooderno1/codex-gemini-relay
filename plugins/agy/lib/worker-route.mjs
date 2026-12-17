// Self-contained: also shipped as a compatibility module for the first
// Windows workers. Only the next worker start may change versions.
import {createHash} from "node:crypto";
import {lstat, readFile, readdir} from "node:fs/promises";
import {homedir} from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

export async function packageFiles(root, dir = "") {
  const result = [];
  for (const name of (await readdir(path.join(root,dir))).sort()) {
    if (!dir && name === ".mcp.json") continue;
    const relative = path.join(dir,name), file = path.join(root,relative);
    const info = await lstat(file);
    if (info.isDirectory()) result.push(...await packageFiles(root,relative));
    else if (info.isFile()) result.push([relative,await readFile(file)]);
    else throw Error("Unexpected link or special file in worker package");
  }
  return result;
}

export function packageDigest(entries) {
  const hash = createHash("sha256");
  for (const [name,bytes] of entries) hash.update(JSON.stringify([name,bytes.length])).update(bytes);
  return hash.digest("hex");
}

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = async f => JSON.parse(await readFile(f,"utf8"));
// Keep 1.0 patch upgrades within their own major version. Older workers
// cannot recognize 1.0 releases and must retain their existing runtime.
// The catalog and all artifacts are still checked independently below.
function release(v) {
  const stable = /^1\.([01])\.(0|[1-9]\d*)$/.exec(v);
  if (stable && Number.isSafeInteger(Number(stable[2]))) return {major:1,minor:Number(stable[1]),patch:Number(stable[2])};
  const match = /^0\.([89])\.(0|[1-9]\d*)$/.exec(v);
  if (!match) return;
  const minor = Number(match[1]), patch = Number(match[2]);
  if (!Number.isSafeInteger(patch) || (minor === 8 && patch < 3)) return;
  return {major:0,minor, patch};
}
// The native bridge serves its original catalog for the entire connection.
// Two disjoint wire contracts. A worker cannot upgrade its transport's tool list.
export function compatibleCatalog(data, version) {
  const catalog = JSON.parse(data);
  if (catalog.initialize?.serverInfo?.version !== version) return false;
  catalog.initialize.serverInfo.version = "0.8.3";
  if (/^1\.1\./.test(version))
    return sha(JSON.stringify(catalog)) === "103d3bca12dc5eeeb771daf6b3c819053266b4548e2bbfc839769e55869f7e67";
  return sha(JSON.stringify(catalog)) === "4662a1ab70b478da97b586321dbb36794a7763a65cd1071a0287d95afab48b2c";
}

// Read the installed profile's own entry. Never follow a path supplied by a
// chat, a neighboring profile or a version number alone. During replacement
// the cache can be missing or ambiguous: keep using the working local copy.
export async function replacement(entry, version, env = process.env) {
  try {
    const current = path.dirname(fileURLToPath(entry));
    const runtime = path.dirname(current);
    const from = release(version);
    if (!/^Worker-[a-f0-9]{24}$/.test(path.basename(current)) || !from ||
        path.relative(runtime,path.join(env.LOCALAPPDATA,"codex-agy/runtime"))) return;
    const cache = path.join(env.CODEX_HOME || path.join(homedir(),".codex"),"plugins/cache/codex-agy-local/agy");
    const candidates = [];
    for (const v of await readdir(cache)) {
      const to = release(v);
      if (from.major===1 && to?.minor!==from.minor) continue;
      if (!to || to.major !== from.major || to.minor < from.minor || (to.minor === from.minor && to.patch <= from.patch)) continue;
      const dir = path.join(cache,v);
      if (!(await lstat(dir)).isDirectory()) continue;
      const manifest = await read(path.join(dir,".codex-plugin/plugin.json"));
      if (manifest.name === "agy" && manifest.version === v) candidates.push(v);
    }
    if (candidates.length!==1) return;
    const [next] = candidates;
    const config = (await read(path.join(cache,next,".mcp.json"))).mcpServers["agy-local"];
    const [mode,node,target,tools,scope] = config.args;
    if (mode!=="--mcp" || config.args.length!==5 || scope!==env.CODEX_AGY_SCOPE ||
        !scope || !path.isAbsolute(node) || path.relative(process.execPath,node) || !path.relative(current,target)) return;
    for (const [file,pattern] of [[target,/^Worker-[a-f0-9]{24}$/],[tools,/^Tools-[a-f0-9]{24}\.json$/],
      [config.command,/^Relay-[a-f0-9]{24}\.exe$/]]) {
      if (!path.isAbsolute(file) || path.relative(path.dirname(file),runtime) || !pattern.test(path.basename(file))) return;
    }
    if (!(await lstat(target)).isDirectory() || !(await lstat(tools)).isFile() ||
        !(await lstat(config.command)).isFile()) return;
    const catalog = await readFile(tools,"utf8");
    if (path.basename(tools)!=="Tools-"+sha(catalog).slice(0,24)+".json" || !compatibleCatalog(catalog,next)) return;
    const entries = await packageFiles(target);
    if (path.basename(target)!=="Worker-"+packageDigest(entries).slice(0,24)) return;
    const qualified = new Map(entries);
    const relay = qualified.get(path.join("native","relay-x64.exe"));
    if (!relay || path.basename(config.command)!=="Relay-"+sha(relay).slice(0,24)+".exe" ||
        !(await readFile(config.command)).equals(relay)) return;
    const m = JSON.parse(qualified.get(path.join(".codex-plugin","plugin.json")));
    if (m.name!=="agy" || m.version!==next || !qualified.has("server.mjs")) return;
    return pathToFileURL(path.join(target,"server.mjs")).href;
  } catch { return undefined; }
}
