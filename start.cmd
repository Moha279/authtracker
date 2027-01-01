@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22.13 or newer is required. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
  echo npm was not found on PATH. Reinstall Node.js from https://nodejs.org and try again.
  pause
  exit /b 1
)

node -e "const [maj,min]=process.versions.node.split('.').map(Number); if(maj<22||(maj===22&&min<13)){console.error('Node.js '+process.versions.node+' is too old. Install Node.js 22.13 or newer from https://nodejs.org.'); process.exit(1)}"
if errorlevel 1 (
  pause
  exit /b 1
)

set "NEED_INSTALL=0"
node -e "const fs=require('fs'),c=require('crypto'); const want=fs.existsSync('package-lock.json')?c.createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex'):'nolock'; const ok=fs.existsSync('node_modules/tsx/dist/cli.mjs')&&fs.existsSync('node_modules/vite/bin/vite.js')&&fs.existsSync('node_modules/.authtracker-lockhash')&&fs.readFileSync('node_modules/.authtracker-lockhash','utf8').trim()===want; process.exit(ok?0:1)"
if errorlevel 1 set "NEED_INSTALL=1"

if "%NEED_INSTALL%"=="1" (
  echo Installing packages ^(first run or updated dependencies^)...
  if exist "package-lock.json" (
    call npm ci --include=dev
  ) else (
    call npm install --include=dev
  )
  if errorlevel 1 (
    echo Package install failed.
    pause
    exit /b 1
  )
  node -e "const fs=require('fs'),c=require('crypto'); fs.mkdirSync('node_modules',{recursive:true}); const h=fs.existsSync('package-lock.json')?c.createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex'):'nolock'; fs.writeFileSync('node_modules/.authtracker-lockhash',h+'\n')"
  if errorlevel 1 (
    echo Could not record install stamp.
    pause
    exit /b 1
  )
)

call npm start
if errorlevel 1 pause
