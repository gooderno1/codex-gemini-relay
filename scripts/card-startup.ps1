param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$startupDir = [Environment]::GetFolderPath('Startup')
$localDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'codex-agy/overlay'
$linkFile = Join-Path $startupDir 'Codex 订阅额度.lnk'
$bootstrap = Join-Path $localDir 'start-installed-card.mjs'
$label = 'codex-agy · 当前用户的 Codex 订阅额度'
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($linkFile)
if ((Test-Path -LiteralPath $linkFile) -and $link.Description -ne $label) {
    throw '启动文件夹已有同名的其他项目，未替换。'
}
if ($Remove) {
    if (Test-Path -LiteralPath $linkFile) { Remove-Item -LiteralPath $linkFile }
    Write-Output '已关闭下次登录时自动启用额度卡。'
    return
}
$nodeExe = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$repo = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $repo
try {
    $codexExe = & $nodeExe --input-type=module -e 'import { executable } from "./plugins/agy/lib/process.mjs"; process.stdout.write(executable("codex"));'
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $codexExe)) { throw '无法定位本机 Codex CLI。' }
} finally { Pop-Location }
$null = New-Item -Path $localDir -ItemType Directory -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-installed-card.mjs') -Destination $bootstrap -Force
function Quote-Literal([string]$value) { return "'" + $value.Replace("'", "''") + "'" }
$launch = '& ' + (Quote-Literal $nodeExe) + ' ' + (Quote-Literal $bootstrap) + ' ' + (Quote-Literal $codexExe)
$link.TargetPath = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
$link.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "' + $launch + '"'
$link.WorkingDirectory = $localDir
$link.WindowStyle = 7
$link.Description = $label
$link.Save()
$saved = $shell.CreateShortcut($linkFile)
if ($saved.Arguments -ne $link.Arguments -or !(Test-Path -LiteralPath $saved.TargetPath)) {
    throw '启动快捷方式写入后核对失败。'
}
Write-Output $linkFile
