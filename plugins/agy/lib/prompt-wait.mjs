import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
export const quietPeriod = 10 * 60_000;

async function desktopDecision(label, signal) {
  if (process.platform === "darwin") {
    const script = [
      "on run argv",
      'set choice to display dialog ((item 1 of argv) & return & return & "agy 已连续 10 分钟没有发回进展。继续等待这个任务吗？") with title "agy" buttons {"停止", "继续等待"} default button "继续等待"',
      "return button returned of choice",
      "end run",
    ].join("\n");
    const {stdout} = await run("/usr/bin/osascript", ["-e", script, label], {signal});
    if (stdout.trim() === "继续等待") return true;
    if (stdout.trim() === "停止") return false;
    throw Error("未能读取等待选择。");
  }
  const script = [
    "Add-Type -AssemblyName PresentationFramework",
    "$answer = [System.Windows.MessageBox]::Show($env:AGY_WAIT_MESSAGE, 'agy', 'YesNo', 'Question', 'Yes')",
    "[Console]::Write($answer.ToString())",
  ].join("\n");
  const message = label + "\n\nagy 已连续 10 分钟没有发回模型或工具进展。继续等待这个任务吗？\n选择“是”继续等待，选择“否”停止本次 agy 调用。";
  const {stdout} = await run("powershell.exe", ["-NoProfile","-NonInteractive","-STA","-EncodedCommand",
    Buffer.from(script,"utf16le").toString("base64")], {
    windowsHide:true, signal, env:{...process.env,AGY_WAIT_MESSAGE:message},
  });
  if (!["Yes","No"].includes(stdout.trim())) throw new Error("未能读取等待选择。");
  return stdout.trim() === "Yes";
}

// A reminder watches one outstanding prompt. Progress or completion dismisses a stale dialog.
export function watchSilence(label, stop, {interval = quietPeriod, decide = desktopDecision} = {}) {
  let timer, dialog;
  function clear() {
    clearTimeout(timer);
    dialog?.abort();
    dialog = null;
  }
  function activity() {
    clear();
    timer = setTimeout(async () => {
      const current = new AbortController();
      dialog = current;
      try {
        const keepWaiting = await decide(label, current.signal);
        if (current.signal.aborted) return;
        if (keepWaiting) activity();
        else stop(new Error("你已选择停止等待，本次 agy 调用已取消。"));
      } catch (error) {
        if (!current.signal.aborted) stop(new Error("无法显示 agy 等待提醒。" + error.message));
      }
    }, interval);
  }
  activity();
  return {activity, clear};
}
