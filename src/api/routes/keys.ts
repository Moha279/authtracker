import { Hono } from 'hono'
import type { ApiKeyRow } from '../../shared/types'
import type { Database } from '../../server/db'
import type { Env } from '../index'
import { PAYLOAD_TOO_LARGE, checkKey, isObject, readJson, type KeyFields } from '../validate'

const keys = new Hono<{ Bindings: Env }>()

type DbKey = { id: string; provider: string; type: ApiKeyRow['type']; ciphertext: string; created_at: string }

// Database columns are snake_case; the API uses the camelCase shared type.
const toApi = (r: DbKey): ApiKeyRow => ({ id: r.id, provider: r.provider, type: r.type, ciphertext: r.ciphertext, createdAt: r.created_at })

const find = (db: Database, id: string) => db.prepare('SELECT * FROM api_keys WHERE id = ?').bind(id).first<DbKey>()

keys.get('/', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM api_keys ORDER BY created_at').all<DbKey>()
  return c.json(results.map(toApi))
})

keys.post('/', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  const fields = isObject(body) ? (checkKey(body) as KeyFields | null) : null
  if (!fields) return c.json({ error: 'invalid' }, 400)

  const row: DbKey = { id: crypto.randomUUID(), ...fields, created_at: new Date().toISOString() }
  await c.env.DB.prepare('INSERT INTO api_keys (id, provider, type, ciphertext, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(row.id, row.provider, row.type, row.ciphertext, row.created_at)
    .run()
  return c.json(toApi(row))
})

keys.put('/:id', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  const fields = isObject(body) ? checkKey(body, true) : null
  if (!fields) return c.json({ error: 'invalid' }, 400)

  const existing = await find(c.env.DB, c.req.param('id'))
  if (!existing) return c.json({ error: 'not-found' }, 404)

  const row = { ...existing, ...fields }
  await c.env.DB.prepare('UPDATE api_keys SET provider = ?, type = ?, ciphertext = ? WHERE id = ?')
    .bind(row.provider, row.type, row.ciphertext, row.id)
    .run()
  return c.json(toApi(row))
})

keys.delete('/:id', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM api_keys WHERE id = ?').bind(c.req.param('id')).run()
  if (result.meta.changes === 0) return c.json({ error: 'not-found' }, 404)
  return c.json({ ok: true })
})

export default keys
