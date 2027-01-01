// Run AuthTracker on your own computer: no Cloudflare, no cloud account, no other provider.
// Start it with `npm start`. Everything (database, setup secret, backups) lives in ./data.
import { serve } from '@hono/node-server'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import app, { type Env } from '../worker/index'
import { openDatabase } from './d1'
import { createGuardedFetch, ensureSetupSecret, resolveBackupDir, resolveOrigin, runDailyBackup } from './runtime'
import { staticFetcher } from './static'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const distDir = path.join(root, 'dist')
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(root, 'data'))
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
const db = openDatabase(path.join(dataDir, 'authtracker.db'))
db.migrate(path.join(root, 'migrations'))

const SETUP_SECRET = ensureSetupSecret(dataDir, process.env.SETUP_SECRET ?? '')

const env: Env = {
  DB: db as unknown as D1Database,
  ASSETS: staticFetcher(distDir) as unknown as Fetcher,
  SETUP_SECRET,
  RP_ID,
  RP_ORIGIN,
  TRUST_CLIENT_HEADER: '1', // no Cloudflare here: trust the socket address set by runtime.ts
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
