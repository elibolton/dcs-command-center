@echo off
setlocal
title DCS Command Center — Guided Setup
cd /d "%~dp0"
echo Launching DCS Command Center Guided Setup...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\start-guided-setup.ps1" %*
if errorlevel 1 (
  echo.
  echo Guided Setup exited with an error. See message above.
  pause
)
endlocal
