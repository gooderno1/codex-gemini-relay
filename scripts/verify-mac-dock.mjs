import {execFileSync} from "node:child_process";
import {mkdtempSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {boardCommand} from "../plugins/agy/mac/control.mjs";

const args = process.argv.slice(2);
if (process.platform !== "darwin" || args.length > 1 || (args.length && !["--live","--multi-window"].includes(args[0]))) {
  throw Error("On macOS, run node scripts/verify-mac-dock.mjs [--live|--multi-window]");
}
const live = args[0] === "--live";
const mac = fileURLToPath(new URL("../plugins/agy/mac/",import.meta.url));
const dir = realpathSync(mkdtempSync(path.join(tmpdir(),"relay-panel-")));
try {
  const binary = path.join(dir,"verify");
  const sources = (live ? ["ChatHeader","ChatTarget","Docking","Relay"] : ["Board","Dashboard","Desktop","Docking","DockWindowEvents","Relay"])
    .map(name=>path.join(mac,name+".swift"));
  const fixture = fileURLToPath(new URL("./verify-mac-dock.swift",import.meta.url));
  execFileSync("/usr/bin/xcrun",["swiftc","-swift-version","5","-warnings-as-errors",
    ...(live ? ["-D","LIVE_DOCK"] : []),...sources,fixture,"-o",binary],{timeout:180000,stdio:"inherit"});
  const status = live ? await boardCommand("status") : null;
  if (live && !status?.running) throw Error("Start the installed Mac board before using --live.");
  execFileSync(binary,live ? ["--live",String(status.pid)] : args,{
    timeout:45000,stdio:"inherit",cwd:dir,
    env:{HOME:dir,CODEX_HOME:dir,CODEX_AGY_ROOT:dir,CODEX_AGY_MAC_DIR:dir,
      CODEX_AGY_CARD_NODE:"/usr/bin/true",PATH:"/usr/bin:/bin:/usr/sbin:/sbin"}
  });
} finally {
  rmSync(dir,{recursive:true,force:true});
}
