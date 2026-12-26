@echo off
rem Installs VibeBuddy from this download: Start Menu shortcut, Python packages, Ollama model.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install_windows.ps1" -Desktop
echo.
pause
