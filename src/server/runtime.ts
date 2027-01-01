import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Env } from '../api/index'
import type { LocalDb } from './db'

const DAILY_BACKUP = /^authtracker-\d{4}-\d{2}-\d{2}\.db$/
const INSTALL_ID = /^[a-f0-9]{12}$/

// Builds the expected WebAuthn origin, omitting default ports (:80 / :443).
export function resolveOrigin(rpId: string, port: number, useTls: boolean, explicitOrigin?: string): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${port}": must be an integer between 1 and 65535.`)
  }
  if (explicitOrigin) return new URL(explicitOrigin).origin
  const scheme = useTls ? 'https' : 'http'
  return new URL(`${scheme}://${rpId}:${port}`).origin
}

type NodeBindings = { incoming?: { socket?: { remoteAddress?: string } } }

// Tell the app who is calling. Any x-authtracker-client sent by the caller is deleted first, so the
// header can only come from the real socket.
export function withClientAddress(req: Request, address?: string): Request {
  const headers = new Headers(req.headers)
  headers.delete('x-authtracker-client')
  if (address) headers.set('x-authtracker-client', address)
  return new Request(req, { headers })
}

// Only answer requests addressed to our own host. This blocks DNS rebinding, where a
// malicious website tricks your browser into talking to this local server.
export function createGuardedFetch(
  appFetch: (req: Request, env: Env) => Response | Promise<Response>,
  env: Env,
  allowedHost: string,
) {
  return {
    // `nodeBindings` is what @hono/node-server passes as the second argument: the raw Node request.
    fetch(req: Request, nodeBindings?: NodeBindings): Response | Promise<Response> {
      let host: string
      try {
        host = new URL(req.url).host
      } catch {
        return new Response('Bad Request', { status: 400 })
      }
      if (host !== allowedHost) return new Response('Forbidden', { status: 403 })
      return appFetch(withClientAddress(req, nodeBindings?.incoming?.socket?.remoteAddress), env)
    },
  }
}

// The setup secret protects the very first passkey. It is made once and kept in data/setup-secret.txt.
export function ensureSetupSecret(dataDir: string, envSecret = ''): string {
  if (envSecret) return envSecret
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const secretFile = path.join(dataDir, 'setup-secret.txt')
  if (!fs.existsSync(secretFile)) {
    fs.writeFileSync(secretFile, crypto.randomBytes(18).toString('base64url'), { mode: 0o600 })
  }
  return fs.readFileSync(secretFile, 'utf8').trim()
}

// Where AuthTracker stores its database, setup secret, TLS certs, and local daily backups:
// 1. Explicit DATA_DIR env var always wins.
// 2. Existing <repoRoot>/data/authtracker.db stays in place (backward compatible).
// 3. New installs default to a per-user app data folder outside the code directory,
//    so updating by extracting a fresh ZIP never hides or loses your vault.
export function resolveDataDir(
  root: string,
  envDataDir = '',
  opts: { platform?: NodeJS.Platform; homeDir?: string; localAppData?: string; xdgDataHome?: string } = {},
): string {
  const trimmed = envDataDir.trim()
  if (trimmed) return path.resolve(trimmed)
  const legacyDir = path.join(root, 'data')
  if (fs.existsSync(path.join(legacyDir, 'authtracker.db'))) return legacyDir
  const platform = opts.platform ?? process.platform
  const home = opts.homeDir ?? os.homedir()
  if (platform === 'win32') {
    const raw = 'localAppData' in opts ? opts.localAppData : process.env.LOCALAPPDATA
    const base = raw?.trim() || path.join(home, 'AppData', 'Local')
    return path.join(base, 'AuthTracker')
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'AuthTracker')
  }
  const raw = 'xdgDataHome' in opts ? opts.xdgDataHome : process.env.XDG_DATA_HOME
  const base = raw?.trim() || path.join(home, '.local', 'share')
  return path.join(base, 'authtracker')
}

export function resolveBackupDir(dataDir: string, envBackupDir = ''): string {
  const trimmed = envBackupDir.trim()
  return trimmed ? path.resolve(trimmed) : path.join(dataDir, 'backups')
}

function ensureInstallId(dataDir: string): string {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const idFile = path.join(dataDir, 'install-id.txt')
  if (fs.existsSync(idFile)) {
    const existing = fs.readFileSync(idFile, 'utf8').trim()
    if (INSTALL_ID.test(existing)) return existing
  }
  const id = crypto.randomBytes(6).toString('hex')
  fs.writeFileSync(idFile, id, { mode: 0o600 })
  try { fs.chmodSync(idFile, 0o600) } catch { /* unsupported on some filesystems */ }
  return id
}

function copyAtomic(src: string, dest: string): void {
  const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL)
    try { fs.chmodSync(tmp, 0o600) } catch { /* unsupported on some filesystems */ }
    fs.renameSync(tmp, dest)
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* ignore cleanup error */ }
    throw err
  }
}

function pruneBackups(dir: string, pattern: RegExp, keep = 14): void {
  const old = fs.readdirSync(dir).filter((f) => pattern.test(f)).sort().slice(0, -keep)
  for (const f of old) fs.rmSync(path.join(dir, f))
}

// Daily backup of the (already encrypted) data, keeping the newest 14 daily copies.
// Always saves a local copy in data/backups; if an external BACKUP_DIR is configured,
// mirrors there too with an install-scoped filename so shared folders never collide.
// Manual backups (authtracker-manual-*.db) are never deleted by pruning.
export function runDailyBackup(db: LocalDb, dataDir: string, now = new Date(), backupDir?: string): string {
  const localDir = path.join(dataDir, 'backups')
  fs.mkdirSync(localDir, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(localDir, 0o700) } catch { /* unsupported on some filesystems */ }
  const day = now.toISOString().slice(0, 10)
  const localFile = path.join(localDir, `authtracker-${day}.db`)
  if (!fs.existsSync(localFile)) db.backupTo(localFile)
  pruneBackups(localDir, DAILY_BACKUP)

  const extraDir = resolveBackupDir(dataDir, backupDir)
  if (path.resolve(extraDir) !== path.resolve(localDir)) {
    try {
      const installId = ensureInstallId(dataDir)
      fs.mkdirSync(extraDir, { recursive: true, mode: 0o700 })
      try { fs.chmodSync(extraDir, 0o700) } catch { /* unsupported on some filesystems */ }
      const extraFile = path.join(extraDir, `authtracker-${installId}-${day}.db`)
      if (!fs.existsSync(extraFile)) copyAtomic(localFile, extraFile)
      pruneBackups(extraDir, new RegExp(`^authtracker-${installId}-\\d{4}-\\d{2}-\\d{2}\\.db$`))
    } catch (err) {
      console.warn('External backup warning:', err)
    }
  }
  return localFile
}
