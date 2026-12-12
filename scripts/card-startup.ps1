param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$repo = (Get-Item -LiteralPath $PSScriptRoot).Parent.FullName
$action = if ($Remove) { 'remove-startup' } else { 'startup' }
& (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source (Join-Path $repo 'plugins/agy/overlay/overlay.mjs') $action
if ($LASTEXITCODE -ne 0) { throw 'Unable to update the sign-in shortcut. Check the existing shortcut and dependencies.' }
if ($Remove) { Write-Output 'Windows sign-in disabled.' }
else { Write-Output 'Codex Gemini Relay will start in the notification area at Windows sign-in.' }
