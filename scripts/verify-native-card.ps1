# Test the production Win32 host, with disposable settings, profile and synthetic quotas.
$ErrorActionPreference='Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$lab=Join-Path ([IO.Path]::GetTempPath()) ('relay-window-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($lab)
$binary=Join-Path $root 'plugins/agy/native/relay-x64.exe'
Push-Location $root
try {
  $view=node --no-warnings --input-type=module -e "import {executable} from './plugins/agy/overlay/overlay.mjs';console.log(await executable())"
  Copy-Item -LiteralPath $view -Destination $lab
}finally{Pop-Location}
$exe=Join-Path $lab (Split-Path -Leaf $view)
$entry=Join-Path $lab 'overlay.mjs'
@'
import {createInterface} from "node:readline";
for await (const line of createInterface({input:process.stdin})) {
  const msg=JSON.parse(line);
  console.log(JSON.stringify(msg.kind==="quota"?
    {checked:"2026-01-01T00:00:00.000Z",groups:["agy","Codex"].map(name=>({name,rows:[{label:"fixture",value:75}]}))}:
    {mode:{available:false,newChat:true,label:"测试中"}}));
  break;
}
'@ | Set-Content -LiteralPath (Join-Path $lab 'native-data.mjs') -Encoding utf8NoBOM
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class RelayTestWindow {
  delegate bool EnumProc(IntPtr h, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb,IntPtr extra);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int id);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder b,int len);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder b,int len);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,int msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr z,int x,int y,int w,int height,uint flags);
  public static IntPtr Find(int process,string title,string type) {
    IntPtr result=IntPtr.Zero;
    EnumWindows(delegate(IntPtr h,IntPtr data){
      int id;GetWindowThreadProcessId(h,out id);
      if(id!=process||!IsWindowVisible(h))return true;
      var b=new StringBuilder(300);var c=new StringBuilder(300);
      GetWindowText(h,b,b.Capacity);GetClassName(h,c,c.Capacity);
      if((title==""||b.ToString().Contains(title))&&c.ToString().StartsWith(type,StringComparison.OrdinalIgnoreCase)){
        result=h;return false;
      }
      return true;
    },IntPtr.Zero);
    return result;
  }
}
'@
$start=[Diagnostics.ProcessStartInfo]::new($binary,'--card')
$start.CreateNoWindow=$true
$start.UseShellExecute=$false
$start.RedirectStandardInput=$true
$start.RedirectStandardOutput=$true
$start.StandardOutputEncoding=[Text.Encoding]::UTF8
$start.WorkingDirectory=$lab
$start.Environment['CODEX_AGY_CARD_NODE']=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
$start.Environment['CODEX_AGY_CARD_EXE']=$exe
$start.Environment['CODEX_AGY_ENTRY']=$entry
$start.Environment['CODEX_AGY_STARTUP_DIR']=$lab
$start.Environment['CODEX_AGY_HOME']=$lab
$start.Environment['CODEX_AGY_DATA']=$lab
$card=[Diagnostics.Process]::Start($start)
function Wait-CardState([string]$label,[scriptblock]$condition){
  $timer=[Diagnostics.Stopwatch]::StartNew()
  while ($timer.Elapsed.TotalSeconds -lt 10) {
    $read=$card.StandardOutput.ReadLineAsync()
    if(!$read.Wait(5500) -or !$read.Result){throw "Card pipe closed on $label"}
    $state=$read.Result|ConvertFrom-Json
    if($state.warning){throw $state.warning}
    if($state.kind -eq 'window' -and (& $condition $state)){
      Write-Host "Passed $label"
      return $state
    }
  }
  throw "Failed $label"
}
function Invoke-CardButton([string]$name) {
  $h=[RelayTestWindow]::Find($card.Id,$name,'Button')
  if($h -eq [IntPtr]::Zero -or ![RelayTestWindow]::PostMessage($h,0xF5,0,0)){throw "Button missing $name"}
}
try {
  $card.StandardInput.WriteLine('{"resident":false,"top":true,"remember":true,"detached":true,"width":302}')
  $initial=Wait-CardState "standalone, topmost, data" {param($s) $s.detached -and $s.systemTopmost -and $s.paintedAt -and $s.settingsVisible}
  Invoke-CardButton 'agy 使用说明'
  $null=Wait-CardState 'help opens' {param($s) $s.helpOpen}
  Invoke-CardButton 'agy 使用说明'
  $null=Wait-CardState 'help closes' {param($s) !$s.helpOpen -and $s.displayVisible}
  $h=[RelayTestWindow]::Find($card.Id,'Codex Gemini Relay','CodexAgyQuota')
  if($h -eq [IntPtr]::Zero -or ![RelayTestWindow]::SetWindowPos($h,0,180,205,0,0,21)){throw 'cannot move'}
  Start-Sleep -Milliseconds 1200
  $saved=Get-Content -LiteralPath (Join-Path $lab 'window.json') -Raw|ConvertFrom-Json
  if(!$saved.placed -or !$saved.detached){throw 'missing position'}
  Write-Host 'Passed move and save'
  Invoke-CardButton '窗口设置'
  Start-Sleep -Milliseconds 950
  $p=Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exe)) | Where-Object Path -eq $exe | Select-Object -First 1
  $dialog=[RelayTestWindow]::Find($p.Id,'窗口设置','')
  if($dialog -eq [IntPtr]::Zero){throw 'window preferences missing'}
  $card.StandardInput.WriteLine('settings')
  Start-Sleep -Milliseconds 300
  if($dialog -ne [RelayTestWindow]::Find($p.Id,'窗口设置','')){throw 'shared settings handle'}
  [void][RelayTestWindow]::PostMessage($dialog,16,0,0)
  if(!$p.WaitForExit(3500)){throw 'settings did not exit'}
  Write-Host 'Passed settings and reuse'
  Invoke-CardButton '收回托盘'
  $null=Wait-CardState 'tuck away' {param($s) $s.reason -eq 'tray' -and !$s.nativeVisible}
  $card.StandardInput.WriteLine('open')
  $null=Wait-CardState 'reopen' {param($s) $s.detached -and $s.mode -eq 'visible'}
  $card.StandardInput.WriteLine('snapshot')
  Start-Sleep -Milliseconds 1100
  if(!(Test-Path -LiteralPath (Join-Path $lab 'quota-card.png'))){throw 'snapshot missing'}
  Write-Host 'Passed standalone capture'
} finally {
  $card.StandardInput.Close()
  if(!$card.WaitForExit(3000)){$card.Kill();throw 'pipe shutdown did not stop the card'}
  if($card.ExitCode){throw "card exit code $($card.ExitCode)"}
}

# Run an isolated tray with the same binary and bootstrap. All fault injection is
# limited to the test tray's own card, verified by the parent process ID and path.
$name="codex-agy-quota-test-"+[guid]::NewGuid().ToString("N")
$start.Environment['CODEX_AGY_PIPE']="\\.\pipe\"+$name
$start.Environment['CODEX_AGY_SCOPE']=$name
$start.Environment['CODEX_AGY_RELEASE']=(Get-Content -Raw -LiteralPath (Join-Path $root 'package.json')|ConvertFrom-Json).version
$start.Arguments='--tray --session'
$tray=[Diagnostics.Process]::Start($start)
function Read-FixtureTray([string]$action='status') {
  $client=[IO.Pipes.NamedPipeClientStream]::new('.',$name,[IO.Pipes.PipeDirection]::InOut)
  try {
    $client.Connect(3000)
    $bytes=[Text.Encoding]::UTF8.GetBytes($action+"`n")
    $client.Write($bytes,0,$bytes.Length)
    $reader=[IO.StreamReader]::new($client)
    return ($reader.ReadToEnd()|ConvertFrom-Json)
  } finally {$client.Dispose()}
}
function Wait-TrayCard([int]$previous) {
  for($i=0;$i -lt 35;$i++){
    $status=Read-FixtureTray
    if($status.trayPid -eq $tray.Id -and $status.cardPid -ne $previous -and $status.mode -eq "visible" -and $status.detached -and $status.paintedAt){return $status}
    Start-Sleep -Milliseconds 200
  }
  throw 'Test tray did not publish a visible card'
}
try {
  $first=Wait-TrayCard 0
  $result=Read-FixtureTray 'snapshot'
  if($result.file -ne (Join-Path $lab 'quota-card.png')){throw 'incorrect tray capture'}
  Write-Host 'Passed tray status and snapshot'
  $victim=Get-CimInstance Win32_Process -Filter "ProcessId=$($first.cardPid)"
  if($victim.ExecutablePath -ne $binary -or $victim.ParentProcessId -ne $tray.Id -or $victim.CommandLine -notmatch '--card'){throw 'not the disposable card'}
  $owned=Get-Process -Id $first.cardPid
  if($owned.Path -ne $binary){throw 'path changed'}
  $owned.Kill()
  $after=Wait-TrayCard $first.cardPid
  Write-Host 'Passed tray recovery after isolated card failure'
  if($after.lifetime -ne 'windows-session'){throw 'wrong lifetime'}
} finally {
  if(!$tray.HasExited){
    try{$null=Read-FixtureTray 'stop'}finally{if(!$tray.WaitForExit(5000)){$tray.Kill();throw 'tray did not stop'}}
  }
  if($tray.ExitCode){throw "tray exit code $($tray.ExitCode)"}
}
Write-Host 'Passed tray shutdown'

# Only send Windows messages to the disposable menu renderer. It reports a
# selection on stdout and has no connection to a tray or live preferences.
foreach($kind in @('display','menu')) {
  $menu=[Diagnostics.ProcessStartInfo]::new($exe,"--native-view $kind")
  $menu.CreateNoWindow=$true
  $menu.UseShellExecute=$false
  $menu.RedirectStandardInput=$true
  $menu.RedirectStandardOutput=$true
  $proc=[Diagnostics.Process]::Start($menu)
  try {
    $proc.StandardInput.WriteLine('{"settings":{"detached":false},"dpi":96,"x":150,"y":250}')
    $proc.StandardInput.Close()
    $target=[IntPtr]::Zero
    for($i=0;$i -lt 40 -and ($target -eq [IntPtr]::Zero) -and !$proc.HasExited;$i++){
      Start-Sleep -Milliseconds 60
      $target=[RelayTestWindow]::Find($proc.Id,'','WindowsForms')
    }
    if(($target -eq [IntPtr]::Zero)){throw "no $kind menu"}
    $y=if($kind -eq 'display'){50}else{57}
    $coord=[IntPtr](80+65536*$y)
    [void][RelayTestWindow]::PostMessage($target,512,0,$coord)
    [void][RelayTestWindow]::PostMessage($target,513,1,$coord)
    [void][RelayTestWindow]::PostMessage($target,514,0,$coord)
    if(!$proc.WaitForExit(3000)){throw "$kind menu did not exit"}
    $action=$proc.StandardOutput.ReadToEnd().Trim()
    if($proc.ExitCode -ne 0 -or ($kind -eq 'display' -and $action -ne 'detach') -or ($kind -eq 'menu' -and $action -ne 'update')){throw "wrong $kind action $action"}
    Write-Host "Passed $kind selection and exit ($action)"
  }finally{
    if(!$proc.HasExited){$proc.Kill()}
  }
}
