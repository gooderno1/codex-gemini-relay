import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { macTools } from "./mac-tools.mjs";

const helper = fileURLToPath(new URL("./media-preview.ps1", import.meta.url));
const png = Buffer.from("89504e470d0a1a0a", "hex");
const jpeg = Buffer.from("ffd8ff", "hex");
const MiB = 1024 * 1024;

async function preview(image, signal) {
  const header = image.mimeType === "image/png" ? png : image.mimeType === "image/jpeg" ? jpeg : null;
  if (!header || (process.platform === "win32" && !path.isAbsolute(process.env.SystemRoot ?? ""))) return null;
  const source = Buffer.from(image.data, "base64");
  if (source.length > 12*MiB || !source.subarray(0,header.length).equals(header)) return null;
  if (header === png && source.includes("acTL")) return null;
  const tool = process.platform === "darwin" ? macTools("preview") : {
    exe:path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe"),
    args:["-NoProfile","-NonInteractive","-File",helper],cwd:path.dirname(helper),
  };
  if (!tool) return null;
  // Static command only. Input and output travel on pipes. Policy restrictions,
  // incompatible images and unavailable system decoders leave the normal replay path intact.
  const bytes = await new Promise(resolve => {
    const child = execFile(tool.exe, tool.args,
      // A checkout's first Swift invocation can build the SDK module cache.
      // Allow the same cold start as scoped text. Installed helpers stay fast.
      {cwd:tool.cwd,windowsHide:true,encoding:"buffer",timeout:tool.exe==="/usr/bin/swift" ? 90000 : 8000,maxBuffer:2*MiB,signal},
      (error, output) => resolve(error ? null : output));
    child.stdin?.on("error",()=>{}).end(source);
  }).catch(()=>null);
  if (!bytes || bytes.length >= source.length/2 || !bytes.subarray(0,header.length).equals(header)) return null;
  return {type:"image",mimeType:image.mimeType,data:bytes.toString("base64")};
}

export async function currentPreviews(plan, {authorizePreview, signal}) {
  const previews = new Map();
  if (!["darwin","win32"].includes(process.platform) || !authorizePreview) return previews;
  const threshold = Math.min(8*MiB, plan.budget/2);
  for (const ref of plan.auto) {
    if (plan.size(ref) < threshold) continue;
    signal?.throwIfAborted();
    await authorizePreview();
    const result = await preview(plan.images.get(ref), signal);
    signal?.throwIfAborted();
    await authorizePreview();
    if (result) previews.set(ref,result);
  }
  return previews;
}
