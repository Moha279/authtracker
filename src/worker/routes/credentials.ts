import { Hono } from 'hono'
import type { CredentialRow } from '../../shared/types'
import type { Env } from '../index'
import { PAYLOAD_TOO_LARGE, checkBlob, isObject, nextUpdatedAt, readJson } from '../validate'

const credentials = new Hono<{ Bindings: Env }>()

type DbCredential = { id: string; provider_id: string; data: string; created_at: string; updated_at: string }

const toApi = (r: DbCredential): CredentialRow => ({
  id: r.id, providerId: r.provider_id, data: r.data, createdAt: r.created_at, updatedAt: r.updated_at,
})

credentials.get('/', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM credentials_v2 ORDER BY created_at, id').all<DbCredential>()
  return c.json(results.map(toApi))
})

credentials.post('/', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!isObject(body) || typeof body.providerId !== 'string' || !body.providerId) return c.json({ error: 'invalid' }, 400)
  const check = checkBlob(body.data)
  if (check === 'invalid') return c.json({ error: 'invalid' }, 400)
  if (check === 'too-large') return c.json({ error: 'too-large' }, 400)

  const provider = await c.env.DB.prepare('SELECT id FROM providers WHERE id = ?').bind(body.providerId).first()
  if (!provider) return c.json({ error: 'not-found' }, 404)

  const now = new Date().toISOString()
  const row: DbCredential = { id: crypto.randomUUID(), provider_id: body.providerId, data: body.data as string, created_at: now, updated_at: now }
  await c.env.DB.prepare('INSERT INTO credentials_v2 (id, provider_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(row.id, row.provider_id, row.data, row.created_at, row.updated_at)
    .run()
  return c.json(toApi(row))
})

credentials.put('/:id', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!isObject(body) || typeof body.updatedAt !== 'string') return c.json({ error: 'invalid' }, 400)
  const check = checkBlob(body.data)
  if (check === 'invalid') return c.json({ error: 'invalid' }, 400)
  if (check === 'too-large') return c.json({ error: 'too-large' }, 400)

  const existing = await c.env.DB.prepare('SELECT * FROM credentials_v2 WHERE id = ?').bind(c.req.param('id')).first<DbCredential>()
  if (!existing) return c.json({ error: 'not-found' }, 404)

  const row: DbCredential = { ...existing, data: body.data as string, updated_at: nextUpdatedAt(existing.updated_at) }
  // The WHERE on updated_at makes this a compare-and-swap: a stale writer changes nothing.
  const result = await c.env.DB.prepare('UPDATE credentials_v2 SET data = ?, updated_at = ? WHERE id = ? AND updated_at = ?')
    .bind(row.data, row.updated_at, row.id, body.updatedAt)
    .run()
  if (result.meta.changes === 0) return c.json({ error: 'stale' }, 409)
  return c.json(toApi(row))
})

credentials.delete('/:id', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM credentials_v2 WHERE id = ?').bind(c.req.param('id')).run()
  if (result.meta.changes === 0) return c.json({ error: 'not-found' }, 404)
  return c.json({ ok: true })
})

export default credentials
