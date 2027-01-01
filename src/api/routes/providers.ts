import { Hono } from 'hono'
import type { ProviderRow } from '../../shared/types'
import { normalizeProvider } from '../../shared/providers'
import type { Database } from '../../server/db'
import type { Env } from '../index'
import { MAX_NAME, PAYLOAD_TOO_LARGE, checkBlob, isObject, nextUpdatedAt, readJson } from '../validate'

const providers = new Hono<{ Bindings: Env }>()

type DbProvider = { id: string; name: string; meta: string; created_at: string; updated_at: string }

const toApi = (r: DbProvider): ProviderRow => ({ id: r.id, name: r.name, meta: r.meta, createdAt: r.created_at, updatedAt: r.updated_at })

const find = (db: Database, id: string) => db.prepare('SELECT * FROM providers WHERE id = ?').bind(id).first<DbProvider>()

// A trimmed, non-empty name up to MAX_NAME, or null.
function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const name = normalizeProvider(v)
  return name && name.length <= MAX_NAME ? name : null
}

providers.get('/', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM providers ORDER BY created_at, id').all<DbProvider>()
  return c.json(results.map(toApi))
})

providers.post('/', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!isObject(body)) return c.json({ error: 'invalid' }, 400)
  const name = cleanName(body.name)
  const meta = checkBlob(body.meta)
  if (!name || meta === 'invalid') return c.json({ error: 'invalid' }, 400)
  if (meta === 'too-large') return c.json({ error: 'too-large' }, 400)

  const now = new Date().toISOString()
  const row: DbProvider = { id: crypto.randomUUID(), name, meta: body.meta as string, created_at: now, updated_at: now }
  await c.env.DB.prepare('INSERT INTO providers (id, name, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(row.id, row.name, row.meta, row.created_at, row.updated_at)
    .run()
  return c.json(toApi(row))
})

providers.put('/:id', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!isObject(body) || typeof body.updatedAt !== 'string') return c.json({ error: 'invalid' }, 400)
  const hasName = 'name' in body
  const hasMeta = 'meta' in body
  if (!hasName && !hasMeta) return c.json({ error: 'invalid' }, 400)
  const name = hasName ? cleanName(body.name) : null
  const meta = hasMeta ? checkBlob(body.meta) : 'ok'
  if ((hasName && !name) || meta === 'invalid') return c.json({ error: 'invalid' }, 400)
  if (meta === 'too-large') return c.json({ error: 'too-large' }, 400)

  const existing = await find(c.env.DB, c.req.param('id'))
  if (!existing) return c.json({ error: 'not-found' }, 404)

  const row: DbProvider = {
    ...existing,
    name: name ?? existing.name,
    meta: hasMeta ? (body.meta as string) : existing.meta,
    updated_at: nextUpdatedAt(existing.updated_at),
  }
  // The WHERE on updated_at makes this a compare-and-swap: a stale writer changes nothing.
  const result = await c.env.DB.prepare('UPDATE providers SET name = ?, meta = ?, updated_at = ? WHERE id = ? AND updated_at = ?')
    .bind(row.name, row.meta, row.updated_at, row.id, body.updatedAt)
    .run()
  if (result.meta.changes === 0) return c.json({ error: 'stale' }, 409)
  return c.json(toApi(row))
})

// Delete the provider and its credentials together, or neither.
providers.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const [, removed] = await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM credentials_v2 WHERE provider_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM providers WHERE id = ?').bind(id),
  ])
  if (removed.meta.changes === 0) return c.json({ error: 'not-found' }, 404)
  return c.json({ ok: true })
})

export default providers
