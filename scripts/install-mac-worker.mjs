// Preserve resources used by a live server when Codex replaces the plugin cache.
// Only publish the pointer after the cached and source package contents match.
import {readFile, lstat} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import path from "node:path";
import {workerPackage} from "./native-worker.mjs";
import {version} from "../plugins/agy/lib/version.mjs";
import {directory,home,savePrivate} from "../plugins/agy/mac/control.mjs";
import {compatibleCatalog,packageDigest,packageFiles} from "../plugins/agy/lib/worker-route.mjs";
import {exec} from "../plugins/agy/lib/process.mjs";

export async function installMacWorker() {
  const source=fileURLToPath(new URL("../plugins/agy",import.meta.url));
  const cache=path.join(home,"plugins/cache/codex-agy-local/agy",version);
  if (!(await lstat(cache)).isDirectory()) throw Error("Missing installed plugin");
  const entries=await packageFiles(source);
  const digest=packageDigest(entries);
  // Codex can omit source assets from its installed cache. At minimum all
  // executable entry points must agree before replacing an active server.
  for (const [name,body] of entries) {
    if (!/\.(mjs|html|json|swift|md|py)$/.test(name)) continue;
    const file=path.join(cache,name);
    if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(body))
      throw Error("Cached plugin differs from checkout: "+name);
  }
  const worker=await workerPackage(source,path.join(directory,"runtime"),true);
  const {stdout}=await exec(process.execPath,["--no-warnings",path.join(worker,"server.mjs"),"--native-catalog"],{timeout:15000});
  if (!compatibleCatalog(stdout,version)) throw Error("Unexpected MCP catalog");
  await savePrivate(path.join(directory,"worker.json"),JSON.stringify({version,digest}));
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)
  await installMacWorker();
