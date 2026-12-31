@echo off
cd /d "%~dp0"
if not exist "node_modules" (
  echo Packages are not installed yet. Run "npm install" first.
  pause
  exit /b 1
)
call npm start
pause
