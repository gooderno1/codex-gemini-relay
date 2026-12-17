import path from "node:path";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { exec } from "./process.mjs";
import { policyMode } from "./chat-policy.mjs";
import { scopedFile, scopedTarget } from "./scoped-files.mjs";

export function clean(value, limit=12000) {
  return String(value ?? "")
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,"[已移除私钥]")
    .replace(/(?:password|passwd|secret|authorization|cookie|api[-_]?key|access[-_]?token|refresh[-_]?token)["']?\s*[:=]\s*[^\r\n]+/gi,"[已移除凭据]")
    .replace(/\b(?:sk-[a-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|gh[pousr]_[a-z0-9]{20,}|github_pat_\w{20,}|Bearer\s+\S+)/gi,"[已移除凭据]")
    .replace(/(?:[a-z]:[\\/]+Users[\\/]+|\/(?:home|Users)\/)[^\\/\s"']+/gi,"[home]")
    .slice(0,limit);
}

// A full-access host can be narrowed to the current workspace, never expanded.
function limited(ctx) {
  if (policyMode(ctx)!=="full") return ctx;
  return {cwd:ctx.cwd,approval_policy:ctx.approval_policy,sandbox_policy:{type:"workspace-write"},
    permission_profile:{type:"managed",network:"restricted",file_system:{type:"restricted",
      entries:[{path:{type:"path",path:ctx.cwd},access:"write"}]}}};
}
const sensitive=/(?:^|[\\/])(?:\.|node_modules[\\/]|credentials(?:[./\\]|$)|id_(?:rsa|ed25519)|secrets?(?:[./\\]|$))|\.(?:pem|pfx|key|p12|kdbx|sqlite|db|exe|bat|cmd|ps1|lnk)$/i;
const shareable=text=>typeof text==="string" && text.length<=48000 && !text.includes("\0") && text.isWellFormed();
export function allowedAction(task,action) {
  if (!["read","write"].includes(action?.op) || typeof action.path!=="string" || !action.path ||
      action.path.length>2048 || !action.path.isWellFormed() || /[\x00-\x1f]/u.test(action.path) ||
      path.isAbsolute(action.path) || sensitive.test(action.path) || action.path.includes("..")) return false;
  if (action.op==="write" && (!shareable(action.text) || clean(action.text,48000)!==action.text)) return false;
  const safe=action.path.replaceAll("\\","/").replace(/[.*+?^$(){}|[\]\\]/g,"\\$&");
  const boundary="[\\s\"'\\x60“”‘’《》〈〉，。、；：！？,;:!?()（）\\[\\]【】]";
  return new RegExp("(?:^|"+boundary+")"+safe+"(?=$|"+boundary+")","u").test(task.replaceAll("\\","/"));
}

// Do not use PATH or launch git in the project. Even a read-only git diff can
// invoke clean filters while reading a worktree. Here git only reads raw objects.
function installedGit() {
  const candidates=process.platform==="win32" ? [
    path.join(process.env.ProgramFiles || "C:\\Program Files","Git/cmd/git.exe"),
    path.join(homedir(),"AppData/Local/Programs/Git/cmd/git.exe"),
  ] : ["/opt/homebrew/bin/git","/usr/local/bin/git","/usr/bin/git"];
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    try {
      const file=realpathSync(candidate);
      accessSync(file,constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Try the next fixed installation. */ }
  }
  throw Error("未找到可信的 Git 安装，未读取差异。");
}

async function headBlob(cwd,file,signal) {
  const git=installedGit(), windows=process.platform==="win32";
  const system=process.env.SystemRoot || "C:\\Windows";
  const env={
    ...(windows ? {SystemRoot:system,PATH:path.join(system,"System32")} : {PATH:"/usr/bin:/bin"}),
    GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:windows ? "NUL":"/dev/null", GIT_OPTIONAL_LOCKS:"0",
    GIT_TERMINAL_PROMPT:"0", GIT_ALLOW_PROTOCOL:"", GIT_NO_LAZY_FETCH:"1",
  };
  const read=async args=>{
    try {
      const {stdout}=await exec(git,["--no-pager","--no-replace-objects","--no-lazy-fetch","--literal-pathspecs",
        "-c","core.fsmonitor=false","-C",cwd,...args],{env,cwd:path.dirname(git),signal,windowsHide:true,
        timeout:5000,encoding:"buffer",maxBuffer:192000});
      return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(stdout);
    } catch { throw Error("无法安全读取 HEAD 中的文本，请确认本地对象完整且 Git 支持 --no-lazy-fetch。"); }
  };
  const name=file.replaceAll("\\","/");
  const entry=await read(["ls-tree","-z","HEAD","--",name]);
  const match=/^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/.exec(entry);
  if (!match || match[2]!==name) throw Error("HEAD 未匹配同名的常规已跟踪文件。");
  return read(["cat-file","blob",match[1]]);
}

// Diff the authorized snapshot, not a second worktree read. Bound the edit
// matrix after trimming common ends, and include two lines around each change.
export function reviewDiff(before,after) {
  if (!shareable(before) || !shareable(after)) throw Error("差异仅支持小型 UTF-8 文本。");
  if ([before,after].some(s=>/-----BEGIN [^-]*PRIVATE KEY-----/i.test(s)))
    throw Error("文件包含私钥标记，未提取或共享差异。");
  if (before===after) throw Error("该文件没有可审查的已跟踪差异。");
  const lines=text=>text.replaceAll("\r\n","\n").match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a=lines(before), b=lines(after), edits=[];
  let i=0,j=0,m=a.length,n=b.length;
  function push(op) {
    edits.push({op,i,j,line:op==="+" ? b[j] : a[i]});
    if (op!=="+") i++;
    if (op!=="-") j++;
  }
  while (i<m && j<n && a[i]===b[j]) push(" ");
  if (i===m && j===n) return "HEAD 与工作区仅有 CRLF/LF 换行差异。";
  while (m>i && n>j && a[m-1]===b[n-1]) { m--; n--; }
  const start=i, width=n-j+1, cells=(m-i+1)*width;
  if (cells>2000000) throw Error("差异过于复杂，请缩小审查范围。");
  const lcs=new Uint16Array(cells);
  const index=(x,y)=>(x-start)*width+y-start;
  for (let x=m-1;x>=i;x--) for (let y=n-1;y>=j;y--) {
    lcs[index(x,y)]=a[x]===b[y] ? 1+lcs[index(x+1,y+1)] : Math.max(lcs[index(x+1,y)],lcs[index(x,y+1)]);
  }
  while (i<m || j<n) {
    if (i<m && j<n && a[i]===b[j]) push(" ");
    else if (j>=n || (i<m && lcs[index(i+1,j)]>=lcs[index(i,j+1)])) push("-");
    else push("+");
  }
  while (i<a.length) push(" ");
  const hunks=[];
  edits.forEach(({op},k)=>{
    if (op===" ") return;
    const from=Math.max(0,k-2), to=Math.min(edits.length,k+3);
    if (hunks.at(-1)?.to>=from) hunks.at(-1).to=to;
    else hunks.push({from,to});
  });
  const output=["--- HEAD\n+++ workspace\n"];
  for (const {from,to} of hunks) {
    const first=edits[from], ai=(edits[to]?.i ?? a.length)-first.i, bj=(edits[to]?.j ?? b.length)-first.j;
    output.push("@@ -"+(first.i+Number(ai>0))+","+ai+" +"+(first.j+Number(bj>0))+","+bj+" @@\n");
    for (const {op,line} of edits.slice(from,to))
      output.push(op+line+(line.endsWith("\n") ? "" : "\n\\ No newline at end of file\n"));
  }
  const result=output.join("");
  if (!shareable(result)) throw Error("差异过长，请缩小审查范围。");
  return result;
}
export async function performFile({task,action,policy,dispatch,valid,signal,turn,mark,diff=false}) {
  if (!dispatch || !allowedAction(task,action) || (diff && action.op!=="read")) throw Error("仅允许本轮用户明确列出的项目相对文本路径，不能访问隐藏文件、凭据或执行命令。");
  const context=limited(await policy()), target=scopedTarget(context,action);
  if (!target || path.relative(context.cwd,target).startsWith("..")) throw Error("宿主权限或文件范围不允许该操作。");
  const writing=action.op==="write";
  const request={provider:"kiro",toolCall:{kind:writing?"edit":"read",locations:[{path:target}],
    rawInput:{Path:target,...(writing ? {Content:action.text}:{}),...(diff ? {DiffAgainst:"HEAD"}:{})}},
    options:[{kind:"allow_once",optionId:"run"},{kind:"reject_once",optionId:"stop"}]};
  const check=async ticket=>await valid(ticket) && scopedTarget(limited(await policy()),action)===target;
  const authorize=async()=>{
    if (await dispatch(request,check,turn)!=="run" || !await check()) throw Error("文件授权已拒绝、失效或任务已变化，已停止。");
    mark(writing ? "write-pending" : "read-pending");
  };
  const result=await scopedFile(context,action,{authorize,signal});
  if (result.status!=="ok") throw Error("文件工具未能确认结果，已停止且不会重试。");
  if (writing && result.text!==action.text) throw Error("磁盘读回不符，请核查文件，未再次写入。");
  if (diff) {
    if (!await check()) throw Error("权限已变更，未读取差异。");
    const before=await headBlob(context.cwd,action.path,signal);
    if (!await check()) throw Error("权限已变更，未返回差异。");
    result.text=reviewDiff(before,result.text);
  }
  if (!shareable(result.text)) throw Error("文件或差异不是可共享的小型文本。");
  mark(writing ? "write-verified" : "read-verified");
  return {path:action.path,op:action.op,verified:true,text:clean(result.text,48000)};
}

// Only explicit --file or --diff allows review to collect extra material.
export function reviewFile(task) {
  const match=/^--(file|diff)\s+(?:"([^"\r\n]+)"|(\S+))(?:\s|$)/.exec(task);
  return match ? {action:{op:"read",path:match[2] ?? match[3]},diff:match[1]==="diff"} : null;
}
export function evidenceSummary(events) {
  return events.slice(-12).map(e=>({
    id:e.id,type:e.type,status:e.status,exitCode:e.exitCode,
    files:e.changes?.slice?.(0,10).map(c=>path.basename(c.path || "")),
    ...(e.type==="commandExecution" && typeof e.aggregatedOutput==="string" ?
      {result:clean(e.aggregatedOutput).split(/\r?\n/).filter(l=>/^(?:# )?(?:tests?|pass|fail|ok\b|not ok\b|verified\b|sha256\b|error\b)/i.test(l)).slice(-8).join("\n").slice(0,600)}:{})
  }));
}
