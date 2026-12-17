import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { policyMode } from "./chat-policy.mjs";
import { macPath, macScoped } from "./mac-scoped.mjs";

const mac = process.platform === "darwin";
const folded = file => mac ? macPath(file).normalize("NFD").toUpperCase().toLowerCase() : file;

const beneath = (root,target) => {
  const rel = path.relative(root,target);
  return rel !== ".." && !rel.startsWith(".."+path.sep) && !path.isAbsolute(rel);
};
const exactTree = (root,target) => beneath(root,target) && path.resolve(root,path.relative(root,target)) === target;
export function scopedTarget(context, action) {
  const mode = policyMode(context), writing = action?.op === "write";
  if (!["workspace-write","read-only"].includes(mode) || !["read","write"].includes(action?.op) ||
      typeof action.path !== "string" || !action.path || action.path.length > 2048 ||
      (writing && (mode !== "workspace-write" || typeof action.text !== "string" || Buffer.byteLength(action.text)>262144))) return null;
  const cwd = context.cwd;
  if (typeof cwd !== "string" || !path.isAbsolute(cwd) || /^(?:[\\/]{2}|[a-z]:[^\\/])/iu.test(action.path)) return null;
  if (mac && (action.path.includes("\\") || !action.path.isWellFormed() || (writing && !action.text.isWellFormed()))) return null;
  const components = (mac ? action.path.replace(/^\//u,"") : action.path).replace(/^[a-z]:[\\/]/iu,"").split(/[\\/]/u);
  if (components.some(s=>!s || s==="." || s===".." || /[~<>:"|?*\x00-\x1f]/u.test(s) || /[. ]$/u.test(s) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/iu.test(s))) return null;
  const target = path.resolve(cwd,action.path);
  if (mac && (target.startsWith("/System/Volumes/") || /^[a-z]:/iu.test(action.path))) return null;
  if (writing && target.split(path.sep).some(s=>[".git",".agents",".codex"].includes(s.toLowerCase()))) return null;
  if (Object.keys(context.permission_profile.file_system).some(k=>!["type","entries"].includes(k)) ||
      Object.keys(context.sandbox_policy).some(k=>!["type","writable_roots","network_access","exclude_tmpdir_env_var","exclude_slash_tmp"].includes(k))) return null;
  const extra = context.sandbox_policy.writable_roots ?? [];
  if (!Array.isArray(extra)) return null;
  const roots = [cwd,...extra];
  if (!roots.every(r=>typeof r==="string" && path.isAbsolute(r)) ||
      !roots.some(r=>exactTree(r,target) && path.relative(r,target)!=="")) return null;
  let readable = false, writable = false;
  for (const entry of context.permission_profile.file_system.entries) {
    if (!entry || Object.keys(entry).some(k=>!["path","access","missing_path_behavior"].includes(k))) return null;
    if (!["write","read","none"].includes(entry.access)) return null;
    if (entry.path?.type==="special") {
      if (!["root","slash_tmp","tmpdir"].includes(entry.path.value?.kind)) return null;
      if (entry.path.value.kind==="root" && entry.access==="read") readable=true;
      else if (entry.access!=="write") return null;
      continue;
    }
    if (entry.path?.type!=="path" || typeof entry.path.path!=="string" || !path.isAbsolute(entry.path.path)) return null;
    if (!beneath(folded(entry.path.path),folded(target))) continue;
    if (entry.access==="none" || (writing && entry.access==="read")) return null;
    if (exactTree(entry.path.path,target)) {
      readable = true;
      if (entry.access==="write") writable=true;
    }
  }
  if (!readable || (writing && !writable)) return null;
  return target;
}

export async function scopedFile(context, action, { authorize = async () => {}, signal } = {}) {
  const target = scopedTarget(context,action);
  if (!target) return {status:"outside",reason:"该文件操作超出本聊天可由 agy 直接使用的文件范围。"};
  if (mac) return macScoped(target, action, authorize, signal);
  if (process.platform!=="win32") return {status:"unavailable",reason:"此平台尚未接入限定路径的文件工具。"};
  await authorize();
  signal?.throwIfAborted();
  const exe = path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const script = fileURLToPath(new URL("./scoped-file.ps1",import.meta.url));
  return new Promise((resolve,reject)=>{
    const child = spawn(exe,["-NoLogo","-NoProfile","-NonInteractive","-File",script],{windowsHide:true,stdio:["pipe","pipe","pipe"]});
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data",s=>{stdout+=s;}); child.stderr.on("data",s=>{stderr+=s;});
    child.on("error",reject);
    child.stdin.on("error",()=>{});
    child.on("close",code=>{
      if (code!==0) return reject(new Error("文件工具已停止。"+stderr.trim().slice(0,300)));
      try {resolve(JSON.parse(stdout));} catch {reject(new Error("文件结果不完整，需核对磁盘，不能重放写入。"));}
    });
    child.stdin.end(JSON.stringify({target,op:action.op,text:action.text}),"utf8");
  });
}
