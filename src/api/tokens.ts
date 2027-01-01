import type { Context, MiddlewareHandler } from 'hono'
import type { Database } from '../server/db'
import type { Env } from './index'
import { clientKey } from './clientKey'
import { authFailures, checkBlocked } from './rateLimit'
import { hashToken, isSignedIn } from './session'

// Access tokens are read-only keys for AI tools. They may only do GET on these exact paths.
const TOKEN_READ_PATHS = new Set(['/api/vault', '/api/providers', '/api/credentials', '/api/accounts'])

// last_used_at is written at most once a minute per token, so reads do not cause a write each time.
const LAST_USED_EVERY_MS = 60_000

export type AuthVariables = { viaToken: boolean }

// "atk_" + 32 random bytes as base64url.
export function newAccessToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `atk_${b64}`
}

// Checks whether the token exists and is not revoked. Expired tokens are distinguished from
// invalid guesses so a naturally expired token does not lock out its replacement.
async function useToken(db: Database, token: string, now = new Date()): Promise<'valid' | 'expired' | 'invalid'> {
  const hash = await hashToken(token)
  const nowIso = now.toISOString()
  const row = await db.prepare('SELECT id, expires_at FROM access_tokens WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(hash)
    .first<{ id: string; expires_at: string | null }>()
  if (!row) return 'invalid'
  if (row.expires_at && row.expires_at <= nowIso) return 'expired'
  const cutoff = new Date(now.getTime() - LAST_USED_EVERY_MS).toISOString()
  await db.prepare('UPDATE access_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)')
    .bind(nowIso, row.id, cutoff)
    .run()
  return 'valid'
}

// The one auth check for every /api route after sign-in:
// a signed-in session passes; otherwise only a valid bearer token on a read-only path passes.
export const apiAuth: MiddlewareHandler<{ Bindings: Env; Variables: AuthVariables }> = async (c, next) => {
  const header = c.req.header('authorization')
  const bearer = header && /^Bearer /i.test(header) ? header.slice(7).trim() : null

  // A blocked client is stopped before we touch the database. Only failures are counted below,
  // so many parallel calls with a valid token can never lock the owner's AI tool out.
  if (bearer !== null) {
    const blocked = checkBlocked(c, 'token')
    if (blocked) return blocked
  }

  c.set('viaToken', false)
  if (await isSignedIn(c as unknown as Context<{ Bindings: Env }>)) return next() // a stray header on a signed-in call is not an attack

  const allowed = c.req.method === 'GET' && TOKEN_READ_PATHS.has(c.req.path)
  if (bearer && allowed) {
    const state = await useToken(c.env.DB, bearer)
    if (state === 'valid') {
      c.set('viaToken', true)
      return next()
    }
    if (state === 'expired') {
      return c.json({ error: 'token-expired' }, 401)
    }
  }
  // An invalid token, or a token on a route it may not use, counts as a failure.
  if (bearer !== null) authFailures.fail(`${clientKey(c)}:token`)
  return c.json({ error: 'unauthenticated' }, 401)
}
