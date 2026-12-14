param([Parameter(Mandatory = $true)][string]$Result, [switch]$ModePointer)
$ErrorActionPreference = 'Stop'
$repo = (Get-Item -LiteralPath $PSScriptRoot).Parent.FullName
$outputFile = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Result)
$build = Join-Path $repo 'local_dev_work'
[void][IO.Directory]::CreateDirectory($build)
$exe = Join-Path $build ('panel-fixture-' + [guid]::NewGuid().ToString('N') + '.exe')
$framework = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319'
try {
    $fixture = if ($ModePointer) { 'ModePointerFixture' } else { 'SourcesPanelFixture' }
    $sources = @('plugins/agy/overlay/QuotaCard.cs', 'plugins/agy/overlay/SourcesPanel.cs', 'plugins/agy/overlay/ChatSurface.cs', 'plugins/agy/overlay/PluginUpdateForm.cs', 'plugins/agy/overlay/HeaderReader.cs', 'plugins/agy/overlay/DetachedCard.cs', 'plugins/agy/overlay/TrayHost.cs', 'plugins/agy/overlay/WindowSettings.cs', 'plugins/agy/overlay/RelayDialog.cs', 'plugins/agy/overlay/NativeView.cs', "test/$fixture.cs") |
        ForEach-Object { Join-Path $repo $_ }
    & (Join-Path $framework 'csc.exe') /nologo /target:winexe /codepage:65001 "/main:$fixture" `
        "/win32icon:$repo\plugins\agy\assets\relay.ico" "/lib:$(Join-Path $framework 'WPF')" /reference:WindowsBase.dll,UIAutomationClient.dll,UIAutomationTypes.dll `
        /reference:System.Drawing.dll,System.Windows.Forms.dll,System.Web.Extensions.dll "/out:$exe" $sources
    if ($LASTEXITCODE -ne 0) { throw 'Windows 验证窗口编译失败' }
    $run = Start-Process -FilePath $exe -ArgumentList ('"' + $outputFile + '"') -WindowStyle Hidden -PassThru
    if (!$run.WaitForExit(30000)) { $run.Kill(); throw 'Windows 验证窗口超时' }
    if ($run.ExitCode -ne 0) { throw "额度卡窗口验证失败。记录在 $outputFile" }
    $report = Get-Content -Raw -Encoding utf8 -LiteralPath $outputFile | ConvertFrom-Json
    if ($ModePointer) { $report }
    else { $report.samples | Format-Table stage,view,nativeVisible,reason,gap,elapsedMs }
} finally {
    if ([IO.File]::Exists($exe)) { Remove-Item -LiteralPath $exe }
}
