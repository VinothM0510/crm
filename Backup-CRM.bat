@echo off
rem Double-click this file to take a full backup of the CRM (database + uploaded files).
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Backup-CRM.ps1"
echo.
pause
