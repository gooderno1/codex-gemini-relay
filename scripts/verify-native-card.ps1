# Test the production Win32 host, with disposable settings, profile and synthetic quotas.
param([switch]$CodexChat)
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
const input=createInterface({input:process.stdin});
const lines=input[Symbol.asyncIterator]();
const msg=JSON.parse((await lines.next()).value);
if(msg.kind==="quota"){
  console.log(JSON.stringify({checked:"2026-01-01T00:00:00.000Z",groups:["agy","Codex"].map(name=>({name,rows:[{label:"fixture",value:75}]}))}));
}else if(msg.header?.title){
  // Only the real reader supplies a header. Test clicks never touch a registry.
  let active=false;
  if(msg.token==="fixture" && msg.control==="reception"){
    console.log('{"confirm":true}');
    active=JSON.parse((await lines.next()).value).ok===true;
  }
  console.log(JSON.stringify({mode:{available:true,active,hookState:"ready"},prior:{token:"fixture"}}));
}else console.log(JSON.stringify({mode:{available:false,newChat:true,label:"测试中"}}));
input.close();
'@ | Set-Content -LiteralPath (Join-Path $lab 'native-data.mjs') -Encoding utf8NoBOM
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class RelayTestWindow {
  delegate bool EnumProc(IntPtr h, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb,IntPtr extra);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,EnumProc cb,IntPtr extra);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int id);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder b,int len);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder b,int len);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,int relation);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window,int message,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern int GetSystemMetricsForDpi(int metric,uint dpi);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect rect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point point);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
  struct Point {public int x,y;}
  struct Rect {public int x,y,right,bottom;}
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,int msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr z,int x,int y,int w,int height,uint flags);
  public static IntPtr Find(int process,string title,string type) {
    IntPtr result=IntPtr.Zero;
    EnumWindows(delegate(IntPtr h,IntPtr data){
      int id;GetWindowThreadProcessId(h,out id);
      if(id!=process||(!IsWindowVisible(h)&&type!="CodexGeminiRelayTray"))return true;
      var b=new StringBuilder(300);var c=new StringBuilder(300);
      GetWindowText(h,b,b.Capacity);GetClassName(h,c,c.Capacity);
      if((title==""||b.ToString().Contains(title))&&c.ToString().StartsWith(type,StringComparison.OrdinalIgnoreCase)){
        result=h;return false;
      }
      return true;
    },IntPtr.Zero);
    return result;
  }
  public static void ClickBody(IntPtr h) {
    Rect r;Point saved;
    if(h==IntPtr.Zero||IsIconic(h)||!GetClientRect(h,out r)||!GetCursorPos(out saved))throw new Exception("No card");
    Point p=new Point{x=r.right/2,y=r.bottom-20};
    if(!ClientToScreen(h,ref p)||WindowFromPoint(p)!=h)throw new Exception("Standalone card is covered");
    try {
      if(!SetCursorPos(p.x,p.y)||WindowFromPoint(p)!=h)throw new Exception("Pointer target changed");
      mouse_event(2,0,0,0,UIntPtr.Zero);
      mouse_event(4,0,0,0,UIntPtr.Zero);
    } finally {SetCursorPos(saved.x,saved.y);}
    for(int i=0;i<25&&GetForegroundWindow()!=h;i++)System.Threading.Thread.Sleep(20);
    if(GetForegroundWindow()!=h)throw new Exception("Card did not take focus");
  }
  // Observe both HWNDs from outside the card process, including the time
  // when the popup is active and settings are being saved synchronously.
  public sealed class Transition : IDisposable {
    readonly System.Threading.Thread thread;
    volatile bool done;
    public int Samples, Missed;
    public Transition(int process) {
      IntPtr owner=GetWindow(Find(process,"","CodexAgyQuota"),4);
      if(owner==IntPtr.Zero)throw new Exception("Docked card has no owner");
      thread=new System.Threading.Thread(()=>{
        while(!done){
          bool visible=false;
          EnumWindows(delegate(IntPtr h,IntPtr data){
            if(h==owner)return false;
            int id;GetWindowThreadProcessId(h,out id);
            if(id==process&&IsWindowVisible(h)&&!IsIconic(h)){
              var b=new StringBuilder(64);
              GetClassName(h,b,b.Capacity);
              if(b.ToString()=="CodexAgyQuota"){visible=true;return false;}
            }
            return true;
          },IntPtr.Zero);
          Samples++;
          if(!visible)Missed++;
          System.Threading.Thread.Sleep(8);
        }
      });
      thread.IsBackground=true;
      thread.Start();
    }
    public void Dispose(){done=true;thread.Join();}
  }
  public static void ChooseMode(IntPtr menu,bool tray,bool detach) {
    Rect r;
    if(!GetClientRect(menu,out r))throw new Exception("Missing menu");
    var point=(IntPtr)(r.right/2+65536*(tray?r.bottom/2:r.bottom*(detach?3:1)/4));
    foreach(int m in new[]{512,513,514})PostMessage(menu,m,(IntPtr)(m==513?1:0),point);
  }
  public static void ClickChild(IntPtr dialog,string text) {
    IntPtr result=IntPtr.Zero;
    EnumChildWindows(dialog,delegate(IntPtr h,IntPtr data){
      var b=new StringBuilder(100);
      GetWindowText(h,b,b.Capacity);
      if(b.ToString()==text && IsWindowVisible(h)){result=h;return false;}
      return true;
    },IntPtr.Zero);
    if(result==IntPtr.Zero||!PostMessage(result,0xF5,IntPtr.Zero,IntPtr.Zero))throw new Exception("Missing "+text);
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
function Find-FixtureView([string]$title='') {
  for($i=0;$i -lt 50;$i++){
    foreach($child in Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exe)) -ErrorAction SilentlyContinue){
      if($child.Path -ne $exe){continue}
      $handle=[RelayTestWindow]::Find($child.Id,$title,'WindowsForms')
      if($handle -ne [IntPtr]::Zero){return $handle}
    }
    Start-Sleep -Milliseconds 75
  }
  throw "Missing test view $title"
}
function Wait-Docked {
  $null=Wait-CardState 'returned to foreground chat' {param($s)
    !$s.detached -and $s.modeAvailable -and $s.foregroundMatches -and $s.ownerMatches -and $s.aboveOwner -and $s.clickThrough
  }
}
function Test-RelayIcons([IntPtr]$window,[switch]$NativeCard) {
  foreach ($size in 0,1) {
    $handle=[RelayTestWindow]::SendMessage($window,0x7f,$size,0)
    if(!$handle){throw "Missing window icon $size"}
    $icon=[Drawing.Icon]::FromHandle($handle)
    $bitmap=$icon.ToBitmap()
    try {
      $metric=if($size){11}else{49}
      $expected=[RelayTestWindow]::GetSystemMetricsForDpi($metric,[RelayTestWindow]::GetDpiForWindow($window))
      if($NativeCard -and $bitmap.Width -ne $expected){throw "Expected a $expected px icon, got $($bitmap.Width)"}
      $blue=0
      $green=0
      for($y=0;$y -lt $bitmap.Height;$y++){
        for($x=0;$x -lt $bitmap.Width;$x++){
          $p=$bitmap.GetPixel($x,$y)
          if($p.A -lt 150 -or $p.R -gt 75){continue}
          if($p.B -gt 200 -and $p.G -lt 120){$blue++}
          if($p.G -gt 170 -and $p.B -gt 130){$green++}
        }
      }
      $minPixels=$bitmap.Width*$bitmap.Height/20
      if($blue -lt $minPixels -or $green -lt $minPixels -or $bitmap.GetPixel(0,0).A -gt 20){
        throw "Unexpected Relay icon, blue $blue, teal $green"
      }
      Write-Host "Passed Relay icon $size ($($bitmap.Width) px, blue $blue, teal $green)"
    } finally {$bitmap.Dispose();$icon.Dispose()}
  }
}
function Test-DetachedFocus([int]$menuMs=450,[switch]$FromSettings) {
  $watch=[RelayTestWindow+Transition]::new($card.Id)
  try {
    if($FromSettings){
      Invoke-CardButton '窗口设置'
      $dialog=Find-FixtureView '窗口设置'
      [RelayTestWindow]::ClickChild($dialog,'独立窗口')
      Start-Sleep -Milliseconds $menuMs
      [RelayTestWindow]::ClickChild($dialog,'保存')
    }else{
      Invoke-CardButton '显示方式'
      $menu=Find-FixtureView
      Start-Sleep -Milliseconds $menuMs
      [RelayTestWindow]::ChooseMode($menu,$false,$true)
    }
    $null=Wait-CardState 'unpinned standalone above Codex' {param($s)
      $s.detached -and $s.modeAvailable -and $s.foregroundMatches -and $s.aboveOwner -and !$s.ownerMatches -and !$s.systemTopmost
    }
  } finally {$watch.Dispose()}
  if($watch.Missed -or $watch.Samples -lt 10){throw "Card not visible in $($watch.Missed) of $($watch.Samples) samples"}
  $entryPoint=if($FromSettings){'settings'}else{'menu'}
  Write-Host "Passed continuous visibility across $entryPoint and detach ($($watch.Samples) samples)"
  if([RelayTestWindow]::Find($card.Id,'Codex · 订阅额度','CodexAgyQuota') -ne [IntPtr]::Zero){throw 'Dock still visible after detach'}
  $h=[RelayTestWindow]::Find($card.Id,'Codex Gemini Relay','CodexAgyQuota')
  [RelayTestWindow]::ClickBody($h)
  # Wait through the next scan and heartbeat, not just the initial stale frame.
  Start-Sleep -Milliseconds 950
  $null=Wait-CardState 'standalone keeps chat while active' {param($s)
    $s.detached -and !$s.foregroundMatches -and $s.modeAvailable -and !$s.modeReadOnly -and $s.fullExecutionVisible
  }
  if([RelayTestWindow]::Find($card.Id,'本聊天由 agy 接待','Button') -eq [IntPtr]::Zero){throw 'lost chat after focus'}
}
try {
  if($CodexChat) {
    $card.StandardInput.WriteLine('{"resident":false,"top":false,"remember":true,"detached":false,"width":302}')
    Wait-Docked
    Test-DetachedFocus
    Invoke-CardButton '本聊天由 agy 接待'
    $null=Wait-CardState 'fixture switch rechecks foreground and header' {param($s) $s.modeActive -and $s.foregroundMatches}
    [RelayTestWindow]::ClickBody([RelayTestWindow]::Find($card.Id,'Codex Gemini Relay','CodexAgyQuota'))
    Invoke-CardButton '显示方式'
    [RelayTestWindow]::ChooseMode((Find-FixtureView),$false,$false)
    Wait-Docked
    Test-DetachedFocus -menuMs 3600
    Invoke-CardButton '窗口设置'
    $dialog=Find-FixtureView '窗口设置'
    $null=Wait-CardState 'background chat stays identified and read only' {param($s) $s.modeAvailable -and $s.modeReadOnly}
    [RelayTestWindow]::ClickChild($dialog,'吸附在 Codex 内')
    [RelayTestWindow]::ClickChild($dialog,'保存')
    Wait-Docked
    if((Get-Content -Raw -LiteralPath (Join-Path $lab 'window.json')|ConvertFrom-Json).detached){throw 'settings did not persist docking'}
    Test-DetachedFocus -FromSettings -menuMs 3600
  }
  $card.StandardInput.WriteLine('{"resident":false,"top":true,"remember":true,"detached":true,"width":302}')
  $initial=Wait-CardState "standalone, topmost, data" {param($s) $s.detached -and $s.systemTopmost -and $s.paintedAt -and $s.settingsVisible}
  Invoke-CardButton 'agy 使用说明'
  $null=Wait-CardState 'help opens' {param($s) $s.helpOpen}
  Invoke-CardButton 'agy 使用说明'
  $null=Wait-CardState 'help closes' {param($s) !$s.helpOpen -and $s.displayVisible}
  $h=[RelayTestWindow]::Find($card.Id,'Codex Gemini Relay','CodexAgyQuota')
  Test-RelayIcons $h -NativeCard
  if(![RelayTestWindow]::PostMessage($h,0x112,0xF020,0)){throw 'cannot minimize'}
  $null=Wait-CardState 'explicit minimize' {param($s) $s.reason -eq 'minimized' -and !$s.nativeVisible}
  $card.StandardInput.WriteLine('open')
  $null=Wait-CardState 'restore minimized card' {param($s) $s.detached -and $s.nativeVisible -and $s.settingsVisible}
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
  Test-RelayIcons $dialog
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
  if($CodexChat){
    $hwnd=[RelayTestWindow]::Find($tray.Id,'','CodexGeminiRelayTray')
    if(!$hwnd -or ![RelayTestWindow]::PostMessage($hwnd,0x8004,1,0x205)){throw 'cannot open tray menu'}
    [RelayTestWindow]::ChooseMode((Find-FixtureView),$true,$false)
    for($i=0;$i -lt 40;$i++){
      Start-Sleep -Milliseconds 200
      $s=Read-FixtureTray
      if(!$s.detached -and $s.foregroundMatches -and $s.ownerMatches -and $s.modeAvailable){break}
    }
    if($i -eq 40){throw 'tray did not restore the docked card'}
    Write-Host 'Passed return to Codex via tray menu'
  }
} finally {
  if(!$tray.HasExited){
    try{$null=Read-FixtureTray 'stop'}finally{if(!$tray.WaitForExit(5000)){$tray.Kill();throw 'tray did not stop'}}
  }
  if($tray.ExitCode){throw "tray exit code $($tray.ExitCode)"}
}
Write-Host 'Passed tray shutdown'

# Only send Windows messages to the disposable menu renderer. It reports a
# selection on stdout and has no connection to a tray or live preferences.
foreach($kind in @('display','menu','models')) {
  $menu=[Diagnostics.ProcessStartInfo]::new($exe,"--native-view $kind")
  $menu.CreateNoWindow=$true
  $menu.UseShellExecute=$false
  $menu.RedirectStandardInput=$true
  $menu.RedirectStandardOutput=$true
  $proc=[Diagnostics.Process]::Start($menu)
  try {
    if($kind -eq 'models') {
      $proc.StandardInput.WriteLine('{"mode":{"kiro":true,"model":"other","models":[{"id":"auto","label":"auto - 200K - 1.3x"},{"id":"other","label":"other"}]},"dpi":96,"x":150,"y":250}')
    } else {
      $proc.StandardInput.WriteLine('{"settings":{"detached":false},"dpi":96,"x":150,"y":250}')
    }
    $proc.StandardInput.Close()
    $target=[IntPtr]::Zero
    for($i=0;$i -lt 40 -and ($target -eq [IntPtr]::Zero) -and !$proc.HasExited;$i++){
      Start-Sleep -Milliseconds 60
      $target=[RelayTestWindow]::Find($proc.Id,'','WindowsForms')
    }
    if(($target -eq [IntPtr]::Zero)){throw "no $kind menu"}
    $y=if($kind -eq 'display'){50}elseif($kind -eq 'models'){12}else{57}
    $coord=[IntPtr](80+65536*$y)
    [void][RelayTestWindow]::PostMessage($target,512,0,$coord)
    [void][RelayTestWindow]::PostMessage($target,513,1,$coord)
    [void][RelayTestWindow]::PostMessage($target,514,0,$coord)
    if(!$proc.WaitForExit(3000)){throw "$kind menu did not exit"}
    $action=$proc.StandardOutput.ReadToEnd().Trim()
    $expected=@{display='detach';menu='update';models='kiroModel:auto'}
    if($proc.ExitCode -ne 0 -or $action -ne $expected[$kind]){throw "wrong $kind action $action"}
    Write-Host "Passed $kind selection and exit ($action)"
  }finally{
    if(!$proc.HasExited){$proc.Kill()}
  }
}
