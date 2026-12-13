import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, link, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const scope = createHash("sha256").update(homedir().toLowerCase()).digest("hex").slice(0,20);
const cache = path.join(process.env.LOCALAPPDATA || homedir(),"codex-agy","runtime");

// Running executables must not lock the checkout or prevent a plugin reinstall.
export async function materialize(name, extension, bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0,24);
  const target = path.join(cache,name+"-"+digest+extension);
  await mkdir(cache,{recursive:true});
  try { await readFile(target); } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const temp = path.join(cache,randomUUID()+".tmp");
    await writeFile(temp,bytes,{flag:"wx"});
    try { await link(temp,target); }
    catch (other) { if (other.code !== "EEXIST") throw other; }
    finally { await unlink(temp); }
  }
  if (!(await readFile(target)).equals(bytes)) throw Error("Windows runtime validation failed");
  return target;
}
export async function windowsRuntime(root = fileURLToPath(new URL("../",import.meta.url))) {
  const bytes = await readFile(path.join(root,"native","relay-x64.exe"));
  return materialize("Relay",".exe",bytes);
}
