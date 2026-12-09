@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
node scripts\update.mjs
set "updateExit=%errorlevel%"
popd
pause
exit /b %updateExit%
