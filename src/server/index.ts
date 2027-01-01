// Run AuthTracker locally on your own computer with Node.js and SQLite.
// Start it with `npm start` (or start.cmd / ./start.sh).
import { serve } from '@hono/node-server'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import app, { type Env } from '../api/index'
import { openDatabase } from './db'
import { createGuardedFetch, ensureSetupSecret, resolveBackupDir, resolveDataDir, resolveOrigin, runDailyBackup } from './runtime'
import { staticFetcher } from './static'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const distDir = path.join(root, 'dist')
const dataDir = resolveDataDir(root, process.env.DATA_DIR)
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? '127.0.0.1' // localhost only; set HOST=0.0.0.0 to allow other devices
const tlsDir = path.join(dataDir, 'tls')
const useTls = fs.existsSync(path.join(tlsDir, 'key.pem')) && fs.existsSync(path.join(tlsDir, 'cert.pem'))

const RP_ID = process.env.RP_ID ?? 'localhost'
const RP_ORIGIN = resolveOrigin(RP_ID, port, useTls, process.env.RP_ORIGIN)

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.warn('Warning: dist/index.html is missing. Run "npm run build" before opening the app.')
}

fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
const dbFile = path.join(dataDir, 'authtracker.db')
const isNewDb = !fs.existsSync(dbFile)
const db = openDatabase(dbFile)
db.migrate(path.join(root, 'migrations'))

const SETUP_SECRET = ensureSetupSecret(dataDir, process.env.SETUP_SECRET ?? '')

const env: Env = {
  DB: db,
  ASSETS: staticFetcher(distDir),
  SETUP_SECRET,
  RP_ID,
  RP_ORIGIN,
}

const allowedHost = new URL(RP_ORIGIN).host
const guarded = createGuardedFetch(app.fetch, env, allowedHost)

const localBackupDir = path.join(dataDir, 'backups')
const backupDir = resolveBackupDir(dataDir, process.env.BACKUP_DIR)

function safeBackup() {
  try {
    runDailyBackup(db, dataDir, new Date(), backupDir)
  } catch (err) {
    console.warn('Backup warning:', err)
  }
}
safeBackup()
const backupTimer = setInterval(safeBackup, 6 * 60 * 60 * 1000).unref()

const options = useTls
  ? { fetch: guarded.fetch, port, hostname: host, createServer: https.createServer, serverOptions: { key: fs.readFileSync(path.join(tlsDir, 'key.pem')), cert: fs.readFileSync(path.join(tlsDir, 'cert.pem')) } }
  : { fetch: guarded.fetch, port, hostname: host }

const server = serve(options as Parameters<typeof serve>[0], () => {
  console.log(`\nAuthTracker is running at ${RP_ORIGIN}`)
  if (isNewDb) console.log(`New empty vault created at: ${dbFile}`)
  console.log(`Data folder: ${dataDir}`)
  if (path.resolve(backupDir) !== path.resolve(localBackupDir)) {
    console.log(`Local backups: ${localBackupDir}`)
    console.log(`External backup mirror: ${backupDir}`)
  } else {
    console.log(`Backup folder: ${localBackupDir}`)
  }
  db.prepare('SELECT id FROM credentials LIMIT 1').first().then((owner) => {
    if (!owner) console.log(`First setup: open the address above and enter this setup secret:\n  ${SETUP_SECRET}\n`)
  })
})

let closing = false
function shutdown() {
  if (closing) return
  closing = true
  clearInterval(backupTimer)
  server.close(() => {
    db.close()
    process.exit(0)
  })
  setTimeout(() => {
    db.close()
    process.exit(0)
  }, 2000).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
