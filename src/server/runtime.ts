import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Env } from '../worker/index'
import type { LocalDb } from './d1'

const DAILY_BACKUP = /^authtracker-\d{4}-\d{2}-\d{2}\.db$/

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
// header can only come from the real socket. (Pair it with TRUST_CLIENT_HEADER in the app's env.)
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

export function resolveBackupDir(dataDir: string, envBackupDir = ''): string {
  const trimmed = envBackupDir.trim()
  return trimmed ? path.resolve(trimmed) : path.join(dataDir, 'backups')
}

// Daily backup of the (already encrypted) data, keeping the newest 14 daily copies.
// Manual backups (authtracker-manual-*.db) are never deleted by pruning.
export function runDailyBackup(db: LocalDb, dataDir: string, now = new Date(), backupDir?: string): string {
  const dir = backupDir ? path.resolve(backupDir) : path.join(dataDir, 'backups')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, `authtracker-${now.toISOString().slice(0, 10)}.db`)
  if (!fs.existsSync(file)) db.backupTo(file)
  const old = fs.readdirSync(dir).filter((f) => DAILY_BACKUP.test(f)).sort().slice(0, -14)
  for (const f of old) fs.rmSync(path.join(dir, f))
  return file
}
