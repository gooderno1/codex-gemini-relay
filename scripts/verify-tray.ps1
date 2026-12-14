param([string]$ResultDir='local_dev_work/tray-check',[switch]$UpdatesOnly,[switch]$UpdateStates)
$ErrorActionPreference='Stop'
$repo=(Get-Item -LiteralPath $PSScriptRoot).Parent.FullName
$out=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ResultDir)
[void][IO.Directory]::CreateDirectory($out)
$token=[guid]::NewGuid().ToString('N')
$folder=Join-Path ([IO.Path]::GetTempPath()) "relay-fixture-$token"
[void][IO.Directory]::CreateDirectory($folder)
$exe=Join-Path $folder "QuotaCard-$token.exe"
$framework=Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319'
$overlay=Join-Path $repo 'plugins/agy/overlay'
$sources=Get-ChildItem -LiteralPath $overlay -Filter '*.cs' | ForEach-Object { $_.FullName }
$test=@((Join-Path $repo 'test/TrayFixture.cs'),(Join-Path $repo 'test/UpdateFixture.cs'))
& (Join-Path $framework 'csc.exe') /nologo /target:winexe /codepage:65001 /main:TrayFixture "/win32icon:$repo\plugins\agy\assets\relay.ico" "/lib:$framework\WPF" /reference:WindowsBase.dll,UIAutomationClient.dll,UIAutomationTypes.dll /reference:System.Drawing.dll,System.Windows.Forms.dll,System.Web.Extensions.dll "/out:$exe" $sources $test
if ($LASTEXITCODE -ne 0) {throw 'Fixture did not compile'}
$node=$env:CODEX_AGY_CARD_NODE
try {
    $env:CODEX_AGY_CARD_NODE=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $mode=if($UpdatesOnly){'updates'}elseif($UpdateStates){'states'}else{'fixture'}
    $argument=$mode+' "'+$out+'" "'+(Join-Path $overlay 'overlay.mjs')+'"'
    $proc=Start-Process -FilePath $exe -ArgumentList $argument -WindowStyle Hidden -PassThru
    if (!$proc.WaitForExit(35000)) { $proc.Kill();throw 'Timed out waiting for tray' }
    $report=if($mode -ne 'fixture'){'updates.json'}else{'tray.json'}
    $record=Get-Content -Raw -LiteralPath (Join-Path $out $report) -Encoding UTF8 | ConvertFrom-Json
    $record.steps
    if($record.error -or $proc.ExitCode -ne 0){throw $record.error}
} finally {
    $env:CODEX_AGY_CARD_NODE=$node
    $resolved=(Resolve-Path -LiteralPath $folder).Path
    if ($resolved -eq [IO.Path]::GetFullPath($folder) -and (Split-Path -Leaf $resolved) -eq "relay-fixture-$token") {
        Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
    }
}
