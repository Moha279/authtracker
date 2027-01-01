// Lost every device? This removes the passkeys and sign-ins so you can set up again: npm run reset-owner
// Your saved accounts and encrypted API keys stay. The setup secret is in <dataDir>/setup-secret.txt.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase } from '../src/server/db'
import { resetOwner } from '../src/server/resetOwner'
import { resolveDataDir } from '../src/server/runtime'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = resolveDataDir(root, process.env.DATA_DIR)
const dbFile = path.join(dataDir, 'authtracker.db')

if (!fs.existsSync(dbFile)) {
  console.log(`No database found at ${dbFile}. Nothing to reset.`)
  process.exit(0)
}

const db = openDatabase(dbFile)
await resetOwner(db)
db.close()

const secretFile = path.join(dataDir, 'setup-secret.txt')
const hasSecretFile = fs.existsSync(secretFile)
console.log(
  hasSecretFile
    ? `Passkeys, sign-ins, and AI access tokens removed. Start the app and set up again with the setup secret from ${secretFile}.`
    : `Passkeys, sign-ins, and AI access tokens removed. Start the app to generate a new setup secret in ${secretFile} (or use your SETUP_SECRET env var).`,
)
