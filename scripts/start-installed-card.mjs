import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

// This small entry lives outside the versioned cache so a Windows login uses
// the active plugin after an upgrade. A removed or disabled plugin stays off.
const codex = process.argv[2];
if (!codex || !path.isAbsolute(codex)) throw new Error("需要本机 Codex CLI 的绝对路径");
const { stdout } = await promisify(execFile)(codex, [
  "plugin", "list", "--marketplace", "codex-agy-local", "--json",
], { windowsHide: true, timeout: 25000 });
const plugin = JSON.parse(stdout).installed.find(p =>
  p.pluginId === "agy@codex-agy-local" && p.installed && p.enabled);
if (plugin && /^\d+\.\d+\.\d+(?:-dev\.\d+)?$/.test(plugin.version)) {
  const home = process.env.CODEX_HOME || path.join(homedir(), ".codex");
  const entry = path.join(home, "plugins", "cache", "codex-agy-local", "agy",
    plugin.version, "overlay", "overlay.mjs");
  await access(entry);
  const { startOverlay } = await import(pathToFileURL(entry));
  await startOverlay(true);
}
