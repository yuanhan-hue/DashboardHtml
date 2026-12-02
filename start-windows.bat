@echo off
rem ============================================================
rem  HTML Version Manager - Windows one-click launcher
rem  Double-click this file. No terminal knowledge needed.
rem  Backend: server.js (Node.js), default port 8778.
rem ============================================================
setlocal
cd /d "%~dp0"
title HVM

set "NODE="
where node >nul 2>&1 && set "NODE=node"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE (
  echo.
  echo   [!] Node.js was not found on this computer.
  echo       The version manager needs it to run.
  echo.
  echo   Opening the download page...
  start "" "https://nodejs.org/zh-cn/download"
  echo.
  echo   Install it ^(Next, Next, Finish^), then double-click this file again.
  echo.
  pause
  exit /b 1
)

rem ---- already running? just open the browser ----
call :isup
if not errorlevel 1 (
  start "" "http://127.0.0.1:8778/"
  exit /b 0
)

if not exist "data" mkdir "data"
echo. >> "data\server.log"

echo.
echo   Starting HTML Version Manager...
start "HVM Server" /min cmd /c ""%NODE%" "server.js" >> "data\server.log" 2>&1"

for /l %%i in (1,1,20) do (
  call :isup
  if not errorlevel 1 goto opened
  ping -n 2 127.0.0.1 >nul
)

echo.
echo   [X] Failed to start the local service.
echo       Last lines of data\server.log:
echo.
type "data\server.log" 2>nul
echo.
echo   Send this window's content to whoever maintains this tool.
echo.
pause
exit /b 1

:opened
start "" "http://127.0.0.1:8778/"
echo.
echo   [OK] Started: http://127.0.0.1:8778/
echo.
echo   A minimized window named "HVM Server" is now running.
echo   Keep it open. Closing it stops the service.
echo.
timeout /t 4 >nul
exit /b 0

:isup
powershell -NoProfile -Command "try{$r=Invoke-WebRequest 'http://127.0.0.1:8778/api/health' -TimeoutSec 2 -UseBasicParsing; if($r.StatusCode -eq 200){exit 0}else{exit 1}}catch{exit 1}" >nul 2>&1
exit /b %errorlevel%
