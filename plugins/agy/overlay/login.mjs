// Copied alongside the cached tray exe. Resolve the enabled version at login.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const {stdout} = await promisify(execFile)(process.env.CODEX_AGY_CARD_CODEX,
  ["plugin","list","--marketplace","codex-agy-local","--json"],{windowsHide:true,timeout:25000});
const plugin=JSON.parse(stdout).installed.find(p=>p.pluginId==="agy@codex-agy-local" && p.enabled && p.installed);
if (!plugin) {
  process.stdout.write('{"kind":"stop"}\n');
  // Stay connected until the owner receives the explicit stop request.
  process.stdin.resume();
} else {
  if (!/^\d+\.\d+\.\d+$/.test(plugin.version)) throw Error("未识别插件版本");
  const home = process.env.CODEX_HOME || path.join(homedir(),".codex");
  const entry = path.join(home,"plugins/cache/codex-agy-local/agy",plugin.version,"overlay/overlay.mjs");
  const {serve}=await import(pathToFileURL(entry));
  await serve(true);
}
