import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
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
async function files(root, dir = "") {
  const result = [];
  for (const name of (await readdir(path.join(root,dir))).sort()) {
    if (!dir && name === ".mcp.json") continue;
    const relative = path.join(dir,name), file = path.join(root,relative);
    const info = await lstat(file);
    if (info.isDirectory()) result.push(...await files(root,relative));
    else if (info.isFile()) result.push([relative,await readFile(file)]);
    else throw Error("Unexpected link or special file in worker package");
  }
  return result;
}

function digest(entries) {
  const hash = createHash("sha256");
  for (const [name,bytes] of entries) hash.update(JSON.stringify([name,bytes.length])).update(bytes);
  return hash.digest("hex");
}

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
export function legacyRoots(lines, cache, runtime, scope) {
  const win = path.win32;
  const roots = new Set();
  for (const line of lines) {
    const argv = (line.match(/"[^"]*"|[^\s"]+/g) || []).map(s=>s.replace(/^"|"$/g,""));
    const [exe,mode,,root,tools,key] = argv;
    if (argv.length !== 6 || mode !== "--mcp" || key !== scope) continue;
    const version = win.basename(root);
    if (!/^0\.[78]\.[012]$/.test(version) || win.relative(win.join(cache,version),root)) continue;
    if (win.relative(runtime,win.dirname(exe)) || !/^Relay-[a-f0-9]{24}\.exe$/i.test(win.basename(exe)) ||
        win.relative(runtime,win.dirname(tools)) || !/^Tools-[a-f0-9]{24}\.json$/i.test(win.basename(tools))) continue;
    roots.add(win.join(cache,version));
  }
  return [...roots];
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
  const roots = legacyRoots(stdout.split(/\r?\n/),cache,runtime,scope);
  if (!roots.length) return;
  const worker = await workerPackage(source,runtime,true);
  return async () => {
    for (const root of roots) await legacyForwarder(root,worker);
  };
}
