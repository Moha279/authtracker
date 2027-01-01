// Lost every device? This removes the passkeys and sign-ins so you can set up again: npm run reset-owner
// Your saved accounts and encrypted API keys stay. The setup secret is in data/setup-secret.txt.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase } from '../src/server/d1'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(root, 'data'))
const dbFile = path.join(dataDir, 'authtracker.db')

if (!fs.existsSync(dbFile)) {
  console.log(`No database found at ${dbFile}. Nothing to reset.`)
  process.exit(0)
}

const db = openDatabase(dbFile)
const revokedAt = new Date().toISOString()
await db.batch([
  ...['credentials', 'sessions', 'device_codes', 'challenges'].map((t) => db.prepare(`DELETE FROM ${t}`)),
  db.prepare('UPDATE access_tokens SET revoked_at = ? WHERE revoked_at IS NULL').bind(revokedAt),
])
db.close()

const hasSecretFile = fs.existsSync(path.join(dataDir, 'setup-secret.txt'))
console.log(
  hasSecretFile
    ? 'Passkeys, sign-ins, and AI access tokens removed. Start the app and set up again with the setup secret from data/setup-secret.txt.'
    : 'Passkeys, sign-ins, and AI access tokens removed. Start the app to generate a new setup secret in data/setup-secret.txt (or use your SETUP_SECRET env var).',
)
