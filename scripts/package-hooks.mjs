// Maintainer-only packaging. Installed hooks never import code from the
// changing main plugin or the checkout. No compiler is needed at install time.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const source = fileURLToPath(new URL("../plugins/agy/lib/", import.meta.url));
const target = fileURLToPath(new URL("../plugins/agy-hooks/lib/", import.meta.url));
const modules = ["desktop-routes", "drafts", "history", "invocation", "kiro-commands", "kiro-state", "process", "registry", "routing", "version", "workflow"].map(m => m + ".mjs");

export async function packageHooks(write = false) {
  if (write) await mkdir(target, { recursive:true });
  for (const name of modules) {
    const bytes = await readFile(path.join(source, name));
    const dest = path.join(target, name);
    if (write) await writeFile(dest, bytes);
    const snapshot = await readFile(dest);
    if (snapshot.equals(bytes)) continue;
    throw Error("Outdated Hooks dependency: " + name);
  }
  if ((await readdir(target)).some(name => !modules.includes(name)))
    throw Error("Unexpected file in the Hooks dependency snapshot");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await packageHooks(process.argv[2] === "--sync");
