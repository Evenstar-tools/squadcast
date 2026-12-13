@echo off
setlocal
pushd "%~dp0"
title SquadCast
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js 22 or later is required. https://nodejs.org/
  pause
  exit /b 1
)
if not exist "node_modules\ws\index.js" (
  call npm.cmd ci --omit=dev --ignore-scripts --no-fund --no-audit
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
node.exe server.mjs --open
if errorlevel 1 pause
popd
endlocal
