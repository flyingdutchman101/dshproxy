@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
echo DSHProxy Windows kit - extract the entire ZIP before building.
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" || goto :nodeerror
call npm.cmd ci --ignore-scripts --omit=dev --no-audit --no-fund || goto :failed
if not exist DSHProxy.exe goto :build
if exist DSHProxyAcpGuardian.exe goto :built
:build
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ".\app\build.ps1"
if errorlevel 1 goto :failed
:built
if not exist DSHProxyAcpGuardian.exe goto :failed
if not exist DSHProxy.exe goto :failed
echo Ready. Open DSHProxy.exe from this extracted folder.
echo ZIP installs do not support Git self-update; replace with a new trusted kit.
popd
pause
exit /b 0
:nodeerror
echo Install Node.js 22 or newer with npm, then rerun this launcher.
:failed
echo Build failed. Check the message above. No app has been started.
popd
pause
exit /b 1
