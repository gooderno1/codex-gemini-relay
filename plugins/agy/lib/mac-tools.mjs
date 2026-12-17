import { execFileSync } from "node:child_process";
import { constants, accessSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { version } from "./version.mjs";

const source = fileURLToPath(new URL("./MacTools.swift", import.meta.url));
let developerTools;
export function hasDeveloperTools() {
  if (process.platform !== "darwin") return false;
  if (developerTools === undefined) {
    try {
      execFileSync("/usr/bin/xcode-select",["-p"],{cwd:path.dirname(source),timeout:1500,stdio:"ignore"});
      developerTools = true;
    } catch { developerTools = false; }
  }
  return developerTools;
}

// A running worker keeps its own helper after an upgrade. Development checkouts
// can use the same source directly when the system toolchain is already present.
export function macTools(operation) {
  if (process.platform !== "darwin" || !["preview","text"].includes(operation)) return null;
  const home = process.env.CODEX_HOME || path.join(homedir(),".codex");
  if (!path.isAbsolute(home)) return null;
  const installed = path.join(home,"codex-agy-mac","helpers",version,"MacTools");
  const cwd = path.dirname(source);
  try {
    const info = lstatSync(installed);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o022)) return null;
    accessSync(installed,constants.X_OK);
    return {exe:installed,args:[operation],cwd};
  } catch (error) {
    if (error.code !== "ENOENT") return null;
  }
  return hasDeveloperTools() ? {exe:"/usr/bin/swift",args:["-swift-version","5",source,operation],cwd} : null;
}
