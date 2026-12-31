import { Hono } from 'hono'
import type { Env } from '../index'
import { hashToken } from '../session'
import { newAccessToken } from '../tokens'
import { MAX_NAME, isObject, readJson } from '../validate'

const accessTokens = new Hono<{ Bindings: Env }>()

type DbToken = { id: string; label: string; created_at: string; last_used_at: string | null; revoked_at: string | null }

// Never includes the token or its hash.
const toApi = (r: DbToken) => ({ id: r.id, label: r.label, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at })

accessTokens.get('/', async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT id, label, created_at, last_used_at, revoked_at FROM access_tokens ORDER BY created_at, id')
    .all<DbToken>()
  return c.json(results.map(toApi))
})

// The token is returned once, here. Only its hash is stored.
accessTokens.post('/', async (c) => {
  const body = await readJson(c.req.raw)
  if (!isObject(body) || typeof body.label !== 'string') return c.json({ error: 'invalid' }, 400)
  const label = body.label.trim()
  if (!label || label.length > MAX_NAME) return c.json({ error: 'invalid' }, 400)

  const id = crypto.randomUUID()
  const token = newAccessToken()
  await c.env.DB.prepare('INSERT INTO access_tokens (id, label, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, label, await hashToken(token), new Date().toISOString())
    .run()
  return c.json({ id, token })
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
