$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$action = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -Path (Join-Path $PSScriptRoot 'ScopedTextFile.cs')
$value = [ScopedTextFile]::Execute($action.target, $action.op -eq 'write', $action.text)
[Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{status='ok'; text=$value}))
