import { randomUUID, createHash } from "node:crypto";
import { packageFiles as files, packageDigest as digest } from "../plugins/agy/lib/worker-route.mjs";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { exec } from "../plugins/agy/lib/process.mjs";

async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

// The bridge outlives the version directory managed by "codex plugin add".
// Keep its worker, resources and overlay together, next to Relay and Tools.
// The machine-specific launcher itself is not part of the worker.
export async function workerPackage(source, runtime, install = false) {
  const entries = await files(source);
  const id = digest(entries);
  const target = path.join(runtime,"Worker-" + id.slice(0,24));
  const check = async () => {
    if (!(await lstat(target)).isDirectory() || digest(await files(target)) !== id)
      throw Error("Windows worker package validation failed");
    return target;
  };
  try { return await check(); }
  catch (error) { if (!install || error.code !== "ENOENT") throw error; }

  await mkdir(runtime,{recursive:true});
  const stage = await mkdtemp(path.join(runtime,"stage-"));
  try {
    for (const [name,bytes] of entries) {
      const file = path.join(stage,name);
      await mkdir(path.dirname(file),{recursive:true});
      await writeFile(file,bytes,{flag:"wx"});
    }
    for (let attempt=0;;attempt++) {
      try { await rename(stage,target); break; }
      catch (error) {
        // A concurrent installer may have published the identical build.
        // Windows may also briefly hold a newly written executable open.
        if (!["EEXIST","ENOTEMPTY","EPERM","EBUSY","EACCES"].includes(error.code)) throw error;
        if (await exists(target)) break;
        if (attempt === 5) throw error;
        await delay(50 * (2 ** attempt));
      }
    }
    return await check();
  } finally {
    if (path.dirname(stage) === runtime && /^stage-[a-zA-Z0-9]{6}$/.test(path.basename(stage)))
      await rm(stage,{recursive:true,force:true,maxRetries:3});
  }
}

// Versions 0.7.0 through 0.8.2 bound the live bridge to a disposable cache
// path. Only consider our own, still-running bridges in this exact profile.
export function legacyRoots(lines, cache, runtime, scope, pinned = new Set()) {
  const win = path.win32;
  const roots = new Set();
  for (const line of lines) {
    const argv = (line.match(/"[^"]*"|[^\s"]+/g) || []).map(s=>s.replace(/^"|"$/g,""));
    const [exe,mode,,root,tools,key] = argv;
    if (argv.length !== 6 || mode !== "--mcp" || key !== scope) continue;
    if (win.relative(runtime,win.dirname(exe)) || !/^Relay-[a-f0-9]{24}\.exe$/i.test(win.basename(exe)) ||
        win.relative(runtime,win.dirname(tools)) || !/^Tools-[a-f0-9]{24}\.json$/i.test(win.basename(tools))) continue;
    const version = win.basename(root);
    if (/^Worker-[a-f0-9]{24}$/.test(version) && !win.relative(win.join(runtime,version),root)) {
      pinned.add(win.join(runtime,version));
      continue;
    }
    if (!/^0\.[78]\.[012]$/.test(version) || win.relative(win.join(cache,version),root)) continue;
    roots.add(win.join(cache,version));
  }
  return [...roots];
}

// Only these two released snapshots predate worker routing. Check both the
// raw folder fingerprint and the full release digest (Git checkout EOL varies).
const released = new Map([
  ["0.8.3","a2fc6eac723e53ecd2375fbd92f727f314ab811be4e6f60661a92e33cd9d5b74"],
  ["0.8.4","7e6183c8649bd688b735227a07f462131cfb44218619e220bde8c2c9157bab5b"],
]);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const normalize = bytes => bytes.includes(0) ? bytes : Buffer.from(bytes.toString("utf8").replaceAll("\r\n","\n"));

async function keep(file,bytes) {
  try { await writeFile(file,bytes,{flag:"wx"}); }
  catch (err) { if (err.code!=="EEXIST") throw err; }
  if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(bytes)) throw Error("Unexpected compatibility file");
}

export async function migratePinned(root, routeBytes) {
  if (!(await lstat(root)).isDirectory()) return false;
  const manifest = path.join(root,".codex-plugin/plugin.json");
  const {name,version} = JSON.parse(await readFile(manifest,"utf8"));
  if (name!=="agy" || !released.has(version)) return false;
  const entries = await files(root);
  const id = digest(entries);
  if (path.basename(root)!=="Worker-"+id.slice(0,24) ||
      digest(entries.map(([n,b])=>[n,normalize(b)]))!==released.get(version)) return false;
  const runtime = path.dirname(root), entry = path.join(root,"server.mjs");
  const original = new Map(entries).get("server.mjs");
  const helper = "Route-"+sha(routeBytes)+".mjs";
  await keep(path.join(runtime,helper),routeBytes);
  await keep(path.join(runtime,"Original-"+id+".bak"),original);
  // Preserve the original serve() fallback. A missing/ambiguous installation
  // must never leave the old bridge without an entry, even during an upgrade.
  const code = original.toString("utf8").replace("} else serve();",`} else if (process.argv[2] === "--stdio-worker") {
  const route = await import("../${helper}").catch(()=>null);
  const next = await route?.replacement(import.meta.url,version);
  if (next) await import(next);
  else serve();
} else serve();`);
  const temp = path.join(runtime,randomUUID()+".tmp");
  try {
    await writeFile(temp,code,{flag:"wx"});
    if (!(await lstat(entry)).isFile() || !(await readFile(entry)).equals(original)) return false;
    await rename(temp,entry);
    return true;
  } finally { await unlink(temp).catch(()=>{}); }
}

export async function legacyForwarder(root, worker) {
  // Never restore a plugin manifest, re-register hooks or replace an existing
  // directory (including customized files, symlinks and junctions).
  if (await exists(root)) return;
  const stage = await mkdtemp(path.join(path.dirname(root),".relay-"));
  const file = path.join(stage,"server.mjs");
  const entry = pathToFileURL(path.join(worker,"server.mjs")).href;
  try {
    await writeFile(file,"// Codex agy legacy bridge\nimport " + JSON.stringify(entry) + ";\n",{flag:"wx"});
    await rename(stage,root);
  } catch (error) {
    await unlink(file).catch(()=>{});
    await rmdir(stage).catch(()=>{});
    if (!await exists(root)) throw error;
  }
}

export async function prepareLegacyUpgrade(cache, runtime, scope, source, warn) {
  if (!await exists(runtime)) return;
  const powershell = path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
  const query = `$ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    Get-CimInstance Win32_Process -Filter "Name LIKE 'Relay-%.exe'" |
      Select-Object -ExpandProperty CommandLine`;
  let stdout;
  try {
    ({stdout} = await exec(powershell,["-NoProfile","-NonInteractive","-Command",query],
      {windowsHide:true,timeout:10000}));
  } catch {
    // Process discovery is optional for the new entry. Do not make WMI a
    // prerequisite for installing the plugin in a restricted environment.
    warn();
    return;
  }
  const pinned = new Set();
  const roots = legacyRoots(stdout.split(/\r?\n/),cache,runtime,scope,pinned);
  if (!roots.length && !pinned.size) return;
  const worker = await workerPackage(source,runtime,true);
  return async () => {
    for (const root of roots) await legacyForwarder(root,worker);
    const route = await readFile(path.join(worker,"lib/worker-route.mjs"));
    for (const root of pinned) {
      try { await migratePinned(root,route); }
      catch { warn(); }
    }
  };
}
