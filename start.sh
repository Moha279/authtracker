#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22.13 or newer is required. Install it from https://nodejs.org and try again." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "npm was not found on PATH. Reinstall Node.js from https://nodejs.org and try again." >&2
  exit 1
fi

node -e "const [maj,min]=process.versions.node.split('.').map(Number); if(maj<22||(maj===22&&min<13)){console.error('Node.js '+process.versions.node+' is too old. Install Node.js 22.13 or newer from https://nodejs.org.'); process.exit(1)}"

if ! node -e "const fs=require('fs'),c=require('crypto'); const want=fs.existsSync('package-lock.json')?c.createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex'):'nolock'; const ok=fs.existsSync('node_modules/tsx/dist/cli.mjs')&&fs.existsSync('node_modules/vite/bin/vite.js')&&fs.existsSync('node_modules/.authtracker-lockhash')&&fs.readFileSync('node_modules/.authtracker-lockhash','utf8').trim()===want; process.exit(ok?0:1)"; then
  echo "Installing packages (first run or updated dependencies)..."
  if [ -f package-lock.json ]; then
    npm ci --include=dev
  else
    npm install --include=dev
  fi
  node -e "const fs=require('fs'),c=require('crypto'); fs.mkdirSync('node_modules',{recursive:true}); const h=fs.existsSync('package-lock.json')?c.createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex'):'nolock'; fs.writeFileSync('node_modules/.authtracker-lockhash',h+'\n')"
fi

exec npm start
