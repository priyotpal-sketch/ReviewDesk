@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 24, then run this file again.
  pause
  exit /b 1
)
echo Starting ReviewDesk. Open the URL printed below in your browser.
echo Keep this window open while you use the app. Press Ctrl+C to stop it.
node server/local.mjs --open
if errorlevel 1 pause

