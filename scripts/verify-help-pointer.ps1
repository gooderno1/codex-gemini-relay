param([string]$IsolatedResult)
# Use the candidate's own fixture, or target the visible installed card when checking a live session.
$ErrorActionPreference = 'Stop'
if ($IsolatedResult) {
    & (Join-Path $PSScriptRoot 'verify-panel.ps1') -Result $IsolatedResult -ModePointer
    return
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -ReferencedAssemblies System.Drawing.Primitives,System.Collections -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
public static class CardPointer {
    public delegate bool Callback(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
    [DllImport("user32.dll")] static extern bool EnumThreadWindows(int thread,Callback cb,IntPtr p);
    public static IntPtr[] Windows(int thread) {
        var list = new List<IntPtr>();
        EnumThreadWindows(thread,(h,p)=>{list.Add(h); return true;},IntPtr.Zero);
        return list.ToArray();
    }
}
'@
[void][CardPointer]::SetThreadDpiAwarenessContext([IntPtr](-4))
$worker = Join-Path $PSScriptRoot '../plugins/agy/overlay/overlay.mjs'
function Read-Card { node --disable-warning=ExperimentalWarning $worker status | ConvertFrom-Json }
function Click-Help {
    if ([CardPointer]::GetForegroundWindow() -ne $chatWindow) { throw '前台窗口已变' }
    $byName = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, 'agy 使用说明')
    foreach ($process in Get-Process -Name 'QuotaCard-*') {
        foreach ($thread in $process.Threads) {
            foreach ($handle in [CardPointer]::Windows($thread.Id)) {
                $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
                $button = $window.FindFirst('Descendants', $byName)
                if (!$button -or $button.Current.IsOffscreen) { continue }
                $rect = $button.Current.BoundingRectangle
                $point = [System.Drawing.Point]::new([int]($rect.X+$rect.Width/2), [int]($rect.Y+$rect.Height/2))
                $target = [IntPtr]$button.Current.NativeWindowHandle
                if ($target -eq [IntPtr]::Zero -or [CardPointer]::WindowFromPoint($point) -ne $target) { continue }
                if (![CardPointer]::SetCursorPos($point.X,$point.Y)) { throw '无法移动测试指针' }
                if ([CardPointer]::WindowFromPoint($point) -ne $target -or [CardPointer]::GetForegroundWindow() -ne $chatWindow) { throw '问号位置已变' }
                [CardPointer]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
                try { Start-Sleep -Milliseconds 55 } finally { [CardPointer]::mouse_event(4,0,0,0,[UIntPtr]::Zero) }
                return
            }
        }
    }
    throw '系统坐标没有命中额度卡的问号'
}
function Wait-Help([bool]$open) {
    for ($sample=0; $sample -lt 20; $sample++) {
        $card = Read-Card
        if ($card.mode -ne 'visible' -or [CardPointer]::GetForegroundWindow() -ne $chatWindow) { throw '前台窗口已变' }
        if ($card.helpOpen -eq $open -and $card.clickThrough) { return }
        Start-Sleep -Milliseconds 150
    }
    throw "未观察到问号切换为 $open"
}
$chatWindow = [CardPointer]::GetForegroundWindow()
$before = Read-Card
if (!$before.helpTargetVisible -or !$before.foregroundMatches) { throw '请在额度卡可见时执行' }
$cursor = [System.Drawing.Point]::Empty
[void][CardPointer]::GetCursorPos([ref]$cursor)
try {
    Click-Help
    Wait-Help (!$before.helpOpen)
    Click-Help
    Wait-Help $before.helpOpen
    '问号两次指针点击通过，卡片正文穿透，前台窗口保持。'
} finally { [void][CardPointer]::SetCursorPos($cursor.X,$cursor.Y) }
