param([switch]$Observer)
$ErrorActionPreference='Stop'
$vswhere="${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs= & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs){throw "MSVC x64 build tools are required"}
$vc=(Get-ChildItem -Path "$vs\VC\Tools\MSVC" -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName
$kit=(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots').KitsRoot10
$version=(Get-ChildItem -LiteralPath "$kit\Include" -Directory | Sort-Object Name -Descending | Select-Object -First 1).Name
$cc="$vc\bin\Hostx64\x64\cl.exe"
$includes=@("$vc\include","$kit\Include\$version\ucrt","$kit\Include\$version\um","$kit\Include\$version\shared","$kit\Include\$version\winrt")|ForEach-Object{"/I$_"}
$libs=@("$vc\lib\x64","$kit\Lib\$version\ucrt\x64","$kit\Lib\$version\um\x64")|ForEach-Object{"/LIBPATH:$_"}
$dir=Join-Path $PSScriptRoot '..\plugins\agy\native'
$outDir=Join-Path $PSScriptRoot '..\local_dev_work\build-native'
[void][IO.Directory]::CreateDirectory($outDir)
Push-Location $dir
try {
  if($Observer) {
    & $cc /nologo /EHsc /std:c++17 /utf-8 /O2 /W4 /MT /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /Brepro @includes "/Fo$outDir\observe.obj" "$PSScriptRoot\observe-memory.cpp" /link /Brepro "/OUT:$outDir\observe.exe" @libs kernel32.lib psapi.lib
    if($LASTEXITCODE){throw "Memory observer build failed"}
    return
  }
  # MCP connections never use the card's graphics, COM or automation libraries.
  & "$kit\bin\$version\x64\rc.exe" /nologo /fo "$outDir\relay.res" relay.rc
  if($LASTEXITCODE){throw "Windows icon compilation failed"}
  $lazy='user32','shell32','gdi32','ole32','oleaut32','comctl32','dwmapi' | ForEach-Object {"/DELAYLOAD:$_.dll"}
  & $cc /nologo /EHsc /std:c++17 /utf-8 /O2 /W4 /MT /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /Brepro @includes "/Fo$outDir\relay.obj" relay.cpp /link /Brepro /SUBSYSTEM:WINDOWS /OPT:REF /OPT:ICF /OUT:relay-x64.exe "$outDir\relay.res" @libs @lazy delayimp.lib kernel32.lib shell32.lib user32.lib gdi32.lib ole32.lib oleaut32.lib uuid.lib uiautomationcore.lib comctl32.lib dwmapi.lib
  if($LASTEXITCODE){throw "Windows relay build failed"}
} finally {Pop-Location}
