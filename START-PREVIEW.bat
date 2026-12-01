@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 24 LTS from https://nodejs.org/ and reopen this file.
  pause
  exit /b 1
)
echo Opening the GambCord preview at http://localhost:4173
start "" http://localhost:4173
node scripts\preview.mjs
pause
