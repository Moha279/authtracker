// Make a backup copy of the database now: npm run backup
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase } from '../src/server/d1'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(root, 'data'))
const dbFile = path.join(dataDir, 'authtracker.db')

if (!fs.existsSync(dbFile)) {
  console.error(`No database found at ${dbFile}. Start the app first with "npm start".`)
  process.exit(1)
}

const db = openDatabase(dbFile)
const file = path.join(dataDir, 'backups', `authtracker-manual-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
db.backupTo(file)
db.close()
console.log(`Backup saved: ${file}\nThe API keys inside are encrypted with your vault password.`)
