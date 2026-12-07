@echo off
rem Sets up Personal Tutor on this Windows PC: see START-HERE.md. Double-click this file. Run it again
rem any time to update. It runs scripts\install.ps1 (PowerShell) for this one run only, without
rem changing any system setting.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1" %*
set CODE=%ERRORLEVEL%
echo.
pause
exit /b %CODE%
