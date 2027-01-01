import { Hono } from 'hono'
import type { Env } from '../index'
import { hashToken } from '../session'
import { newAccessToken } from '../tokens'
import { MAX_NAME, PAYLOAD_TOO_LARGE, isObject, readJson } from '../validate'

const accessTokens = new Hono<{ Bindings: Env }>()

export const DEFAULT_TOKEN_DAYS = 90
export const MAX_TOKEN_DAYS = 365

type DbToken = { id: string; label: string; created_at: string; last_used_at: string | null; revoked_at: string | null; expires_at: string | null }

// Never includes the token or its hash.
const toApi = (r: DbToken) => ({
  id: r.id,
  label: r.label,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
  expiresAt: r.expires_at,
})

accessTokens.get('/', async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT id, label, created_at, last_used_at, revoked_at, expires_at FROM access_tokens ORDER BY created_at, id')
    .all<DbToken>()
  return c.json(results.map(toApi))
})

// The token is returned once, here. Only its hash is stored.
accessTokens.post('/', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!isObject(body) || typeof body.label !== 'string') return c.json({ error: 'invalid' }, 400)
  const label = body.label.trim()
  if (!label || label.length > MAX_NAME) return c.json({ error: 'invalid' }, 400)

  const now = new Date()
  let expiresAt: string | null
  if (!('expiresInDays' in body) || body.expiresInDays === undefined) {
    expiresAt = new Date(now.getTime() + DEFAULT_TOKEN_DAYS * 24 * 60 * 60 * 1000).toISOString()
  } else if (body.expiresInDays === null) {
    expiresAt = null
  } else if (
    typeof body.expiresInDays === 'number' &&
    Number.isInteger(body.expiresInDays) &&
    body.expiresInDays >= 1 &&
    body.expiresInDays <= MAX_TOKEN_DAYS
  ) {
    expiresAt = new Date(now.getTime() + body.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
  } else {
    return c.json({ error: 'invalid' }, 400)
  }

  const id = crypto.randomUUID()
  const token = newAccessToken()
  await c.env.DB.prepare('INSERT INTO access_tokens (id, label, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, label, await hashToken(token), now.toISOString(), expiresAt)
    .run()
  return c.json({ id, token, expiresAt })
})

// Revoking twice is fine: the first revoke time is kept.
accessTokens.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const found = await c.env.DB.prepare('SELECT id FROM access_tokens WHERE id = ?').bind(id).first()
  if (!found) return c.json({ error: 'not-found' }, 404)
  await c.env.DB.prepare('UPDATE access_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(new Date().toISOString(), id)
    .run()
  return c.json({ ok: true })
})

export default accessTokens
