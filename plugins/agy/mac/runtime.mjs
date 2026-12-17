import {realpathSync} from "node:fs";
import {lstat,readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {fileURLToPath,pathToFileURL} from "node:url";
import path from "node:path";
import {packageDigest,packageFiles,compatibleCatalog} from "../lib/worker-route.mjs";
import {compareVersions} from "../lib/version.mjs";

// An open transport retains its original tool list. Switch only on a quiet
// request boundary, to a verified runtime in this exact Codex installation.
export function macRuntime(entry,initial,fallback,home=process.env.CODEX_HOME || path.join(homedir(),".codex")) {
  // Node resolves the main module to its physical path. Resolve only the
  // profile root, then pin that root even if its alias is later repointed.
  let root;
  try { root=realpathSync.native(home); } catch { return null; }
  const suffix=path.join("plugins/cache/codex-agy-local/agy",initial,"server.mjs");
  const source=fileURLToPath(entry);
  if (![root,home].some(base=>!path.relative(source,path.join(base,suffix)))) return null;
  const cache=path.join(root,"plugins/cache/codex-agy-local/agy");
  const directory=path.join(root,"codex-agy-mac");
  let current=fallback, version=initial, lastDigest, loading;
  async function load() {
    try {
      const pointer=JSON.parse(await readFile(path.join(directory,"worker.json"),"utf8"));
      const {version:next,digest}=pointer;
      if (!/^1\.[01]\.(?:0|[1-9]\d*)$/.test(next) || next.split(".")[1]!==initial.split(".")[1] || !/^[0-9a-f]{64}$/.test(digest) ||
          compareVersions(next,version)<0 || (version===next && lastDigest)) return current;
      const registered=path.join(cache,next);
      const worker=path.join(directory,"runtime","Worker-"+digest.slice(0,24));
      for (const dir of [registered,worker]) if (!(await lstat(dir)).isDirectory()) return current;
      const entries=await packageFiles(worker);
      if (packageDigest(entries)!==digest) return current;
      const files=new Map(entries);
      const manifest=JSON.parse(files.get(path.join(".codex-plugin","plugin.json")));
      if (manifest.name!=="agy" || manifest.version!==next) return current;
      for (const [name,body] of entries) {
        if (!/\.(mjs|html|json|swift|md|py)$/.test(name)) continue;
        const file=path.join(registered,name);
        if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(body)) return current;
      }
      const module=await import(pathToFileURL(path.join(worker,"server.mjs")).href+"?mac-worker");
      if (!compatibleCatalog(JSON.stringify(await module.catalog()),next)) return current;
      current=module; version=next; lastDigest=digest;
    } catch { /* Missing or partially replaced installation: keep the old one. */ }
    return current;
  }
  const waiting=new Set();
  return {
    acquire(idle) {
      if (loading) return loading;
      if (!idle || waiting.size || current.hasLiveNativeCalls()) return Promise.resolve(current);
      loading=load().finally(()=>{ loading=null; });
      return loading;
    },
    completed(req,result) {
      if (req.method!=="tools/call") return;
      const item=result?.structuredContent;
      if (req.params?.name==="agy_review" && item) waiting.delete(req.params.arguments?.workId);
      if (item?.kind==="work" && !item.native && item.workId) waiting.add(item.workId);
    },
    close(){ current.cancelAllNative(); },
  };
}
