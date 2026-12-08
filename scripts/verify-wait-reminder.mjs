import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const {version} = JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"));
const installed = path.join(process.env.CODEX_HOME || path.join(homedir(),".codex"),
  "plugins/cache/codex-agy-local/agy",version);
const {watchSilence} = await import(process.argv.includes("--source") ? "../plugins/agy/lib/prompt-wait.mjs" :
  pathToFileURL(path.join(installed,"lib/prompt-wait.mjs")));
const label = "agy 合成提醒测试 " + randomUUID();
const stopped = Promise.withResolvers();
const watch = watchSilence(label, stopped.resolve, {interval:250});
// Match the unique test text as well as the window title before invoking either test button.
const probe = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -Namespace AgyProbe -Name Dialog -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr button, System.IntPtr control);'
$type = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$title = New-Object System.Windows.Automation.PropertyCondition($type::NameProperty, 'agy')
$limit = [DateTime]::UtcNow.AddSeconds(18)
$lastWindow = 0
foreach ($button in '6','7') {
  $clicked = $false
  while ([DateTime]::UtcNow -lt $limit -and !$clicked) {
    foreach ($win in $type::RootElement.FindAll($scope::Children,$title)) {
      try {
        if ($win.Current.NativeWindowHandle -eq $lastWindow) { continue }
        $parts = $win.FindAll($scope::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        if (!($parts | Where-Object { $_.Current.Name.StartsWith($env:AGY_TEST_LABEL) })) { continue }
        $control = $parts | Where-Object { $_.Current.AutomationId -eq $button } | Select-Object -First 1
        if (!$control) { continue }
        $lastWindow = $win.Current.NativeWindowHandle
        if (![AgyProbe.Dialog]::PostMessage([IntPtr]$win.Current.NativeWindowHandle,0x111,[IntPtr][int]$button,[IntPtr]$control.Current.NativeWindowHandle)) { throw "Test button message failed" }
        $clicked = $true
        [Console]::WriteLine($button)
        break
      } catch [System.Windows.Automation.ElementNotAvailableException] { }
    }
    if (!$clicked) { Start-Sleep -Milliseconds 100 }
  }
  if (!$clicked) { throw "Test reminder button not found: $button" }
}`;
try {
  const {stdout} = await promisify(execFile)("powershell.exe", ["-NoProfile","-STA","-EncodedCommand",
    Buffer.from(probe,"utf16le").toString("base64")],{windowsHide:true,timeout:22000,env:{...process.env,AGY_TEST_LABEL:label}});
  assert.deepEqual(stdout.trim().split(/\s+/),["6","7"]);
  const timer = setTimeout(()=>stopped.reject(new Error("Stop was not delivered")),3000);
  try { assert.match((await stopped.promise).message,/已取消/); } finally { clearTimeout(timer); }
  console.log(JSON.stringify({version,continued:true,stopped:true}));
} catch (error) {
  console.error("Windows 提醒测试失败",error.stdout?.trim(),error.stderr?.match(/Test reminder button not found: [67]/)?.[0] ?? error.code,
    (await Promise.race([stopped.promise,Promise.resolve(null)]))?.message);
  process.exitCode=1;
} finally { watch.clear(); }
