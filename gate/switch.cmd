@echo off
chcp 65001 >nul
setlocal
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0switch.ps1" %*
if errorlevel 1 pause
endlocal
