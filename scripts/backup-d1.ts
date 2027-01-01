// Export an off-Cloudflare backup of the remote D1 database: npm run backup:d1
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBackupDir } from '../src/server/runtime'

const BINDING_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/

export function d1BackupFileName(now = new Date()): string {
  return `authtracker-d1-${now.toISOString().replace(/[:.]/g, '-')}.sql`
}

export function d1BackupArgs(dbBinding: string, outFile: string): string[] {
  if (!BINDING_NAME.test(dbBinding)) {
    throw new Error(`Invalid D1 binding name "${dbBinding}". Start with a letter or underscore and use letters, digits, underscores, or hyphens.`)
  }
  return ['d1', 'export', dbBinding, '--remote', '--output', outFile]
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const wranglerConfig = path.join(root, 'wrangler.toml')
  if (!fs.existsSync(wranglerConfig)) {
    console.error('No wrangler.toml found. Copy wrangler.example.toml to wrangler.toml and configure your D1 database first.')
    process.exit(1)
  }

  const wranglerBin = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  if (!fs.existsSync(wranglerBin)) {
    console.error('Wrangler CLI not found in node_modules. Run "npm install" first.')
    process.exit(1)
  }

  const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(root, 'data'))
  const backupDir = resolveBackupDir(dataDir, process.env.BACKUP_DIR)
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(backupDir, 0o700) } catch { /* unsupported on some filesystems */ }

  const outFile = path.join(backupDir, d1BackupFileName())
  const dbBinding = process.env.D1_BINDING ?? 'DB'
  const prevUmask = process.platform === 'win32' ? null : process.umask(0o077)
  try {
    execFileSync(process.execPath, [wranglerBin, ...d1BackupArgs(dbBinding, outFile)], {
      cwd: root,
      stdio: 'inherit',
    })
  } finally {
    if (prevUmask !== null) process.umask(prevUmask)
    if (fs.existsSync(outFile)) {
      try { fs.chmodSync(outFile, 0o600) } catch { /* unsupported on some filesystems */ }
    }
  }
  console.log(`D1 backup saved: ${outFile}\nAPI keys inside are encrypted with your vault password, while provider names and logins are plaintext — store it privately.`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
