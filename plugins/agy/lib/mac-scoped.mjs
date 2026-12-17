import { spawn } from "node:child_process";
import { once } from "node:events";
import { readlinkSync } from "node:fs";
import { macTools } from "./mac-tools.mjs";

// Darwin advertises /var/folders paths in TMPDIR. Expand only these two
// immutable system aliases, and apply the same mapping to every policy entry.
export function macPath(file) {
  if (process.platform !== "darwin") return file;
  const base = /^\/(tmp|var)(?:\/|$)/.exec(file)?.[1];
  if (base) {
    try {
      if (readlinkSync("/"+base) === "private/"+base) return "/private"+file;
    } catch { /* Any other link is rejected by openat. */ }
  }
  return file;
}

// A failed handshake cannot cause the operation to run. Until the permission
// callback succeeds, the child receives only the target and operation kind.
export async function macScoped(target, action, authorize, signal) {
  const tool = macTools("text");
  if (!tool) return {status:"unavailable",reason:"未找到 Mac 限定文件工具或 Swift 命令行工具。"};
  signal?.throwIfAborted();
  const write = action.op === "write", text = write ? action.text : "";
  const child = spawn(tool.exe,tool.args,{cwd:tool.cwd,stdio:["pipe","pipe","ignore"],timeout:90_000,signal});
  const done = once(child,"close").then(([code])=>code).catch(()=>-1);
  child.stdin.on("error",()=>{});
  let started = false;
  try {
    child.stdin.write(JSON.stringify({target:macPath(target),op:action.op,length:Buffer.byteLength(text)})+"\n");
    const output = [];
    let length = 0, hello = "";
    for await (const chunk of child.stdout) {
      if (!started) {
        hello += chunk.toString("ascii");
        if (!"ready\n".startsWith(hello)) throw Error("文件工具握手失败。");
        if (hello !== "ready\n") continue;
        await authorize();
        signal?.throwIfAborted();
        started = true;
        child.stdin.end("run\n"+text,"utf8");
      } else {
        length += chunk.length;
        if (length > 262144) throw Error("文件结果超出上限，已停止。");
        output.push(chunk);
      }
    }
    if (await done !== 0 || !started)
      throw Error(started ? "文件身份或内容已变更，或操作未完成。请核对磁盘，不要重放写入。" :
        "文件不在可核验的本地范围内，或路径含链接、非普通文件、名称不一致或文件过大。");
    const result = Buffer.concat(output).toString("utf8");
    if (write && result !== text) throw Error("文件结果不完整，需核对磁盘，不能重放写入。");
    return {status:"ok",text:result};
  } finally {
    child.stdin.destroy();
    if (child.exitCode == null && child.signalCode == null) child.kill();
    await done;
  }
}
