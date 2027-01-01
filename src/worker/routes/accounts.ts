import { Hono } from 'hono'
import { mergeAccounts, type ParsedRow } from '../../shared/csv'
import { SIGN_IN_METHODS, type AccountRow } from '../../shared/types'
import type { Env } from '../index'
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, PAYLOAD_TOO_LARGE, checkAccount, chunkJsonByBytes, isObject, nextUpdatedAt, readJson, type AccountFields } from '../validate'

const accounts = new Hono<{ Bindings: Env }>()

// The v2 columns are NULL on rows saved before v2.
type DbAccount = {
  id: string; name: string; url: string; email: string; method: AccountRow['method']
  methods: string | null; tfa: string | null; recovery_location: string | null; workspace: string | null; billing: string | null
  created_at: string; updated_at: string
}

// methods is stored as a JSON array; an old row (or unreadable JSON) falls back to [method].
function readMethods(r: DbAccount): AccountRow['methods'] {
  try {
    const list = r.methods ? JSON.parse(r.methods) : null
    const valid = Array.isArray(list) ? list.filter((m) => SIGN_IN_METHODS.includes(m)) : []
    if (valid.length > 0) return valid
  } catch { /* fall through */ }
  return [r.method]
}

// Database columns are snake_case; the API uses the camelCase shared type.
const toApi = (r: DbAccount): AccountRow => {
  const methods = readMethods(r)
  return {
    id: r.id, name: r.name, url: r.url, email: r.email, method: methods[0], methods,
    tfa: (r.tfa ?? 'unknown') as AccountRow['tfa'],
    recoveryLocation: r.recovery_location ?? '', workspace: r.workspace ?? '', billing: r.billing ?? '',
    createdAt: r.created_at, updatedAt: r.updated_at,
  }
}

// PUT: a methods list replaces the stored one. A lone "method" (the current UI) keeps the stored list,
// moving that method to the front when it is not already in it.
function putMethods(existing: DbAccount, fields: Partial<AccountFields>): Pick<DbAccount, 'method' | 'methods'> {
  const stored = readMethods(existing)
  let methods = fields.methods
  if (!methods && fields.method) methods = stored.includes(fields.method) ? stored : [fields.method, ...stored]
  if (!methods) return { method: existing.method, methods: existing.methods }
  return { method: methods[0], methods: JSON.stringify(methods) }
}

const find = (db: D1Database, id: string) => db.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first<DbAccount>()

async function listAll(db: D1Database): Promise<AccountRow[]> {
  const { results } = await db.prepare('SELECT * FROM accounts ORDER BY name COLLATE NOCASE').all<DbAccount>()
  return results.map(toApi)
}

accounts.get('/', async (c) => c.json(await listAll(c.env.DB)))

accounts.post('/import', async (c) => {
  const body = await readJson(c.req.raw, MAX_IMPORT_BYTES)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!Array.isArray(body)) return c.json({ error: 'invalid' }, 400)
  if (body.length > MAX_IMPORT_ROWS) return c.json({ error: 'too-many-rows' }, 400)

  // Check every row first, so one bad row means nothing is written.
  const rows: ParsedRow[] = []
  for (let i = 0; i < body.length; i++) {
    const fields = isObject(body[i]) ? (checkAccount(body[i]) as AccountFields | null) : null
    if (!fields) return c.json({ error: 'invalid-row', row: i }, 400)
    rows.push(fields)
  }

  const { toCreate, toUpdate } = mergeAccounts(await listAll(c.env.DB), rows)
  // db.batch([]) can fail on D1, so skip the write when there is nothing to do.
  if (toCreate.length === 0 && toUpdate.length === 0) return c.json({ created: 0, updated: 0 })
  const now = new Date().toISOString()
  const db = c.env.DB
  // D1 limits both statement count and bound parameter size, so chunk by byte size
  // per json_each statement inside one atomic batch.
  const statements: D1PreparedStatement[] = []
  for (const json of chunkJsonByBytes(toCreate, (r) => ({ id: crypto.randomUUID(), ...r, methods: JSON.stringify(r.methods ?? [r.method]) }))) {
    statements.push(db.prepare(
      `INSERT INTO accounts (id, name, url, email, method, methods, tfa, recovery_location, workspace, billing, created_at, updated_at)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.name'), json_extract(value, '$.url'),
              json_extract(value, '$.email'), json_extract(value, '$.method'), json_extract(value, '$.methods'),
              json_extract(value, '$.tfa'), json_extract(value, '$.recoveryLocation'),
              json_extract(value, '$.workspace'), json_extract(value, '$.billing'), ?2, ?2
       FROM json_each(?1)`,
    ).bind(json, now))
  }
  for (const json of chunkJsonByBytes(toUpdate, (r) => ({
    id: r.id, url: r.url, method: r.method, methods: JSON.stringify(r.methods), tfa: r.tfa,
    recoveryLocation: r.recoveryLocation, workspace: r.workspace, billing: r.billing,
  }))) {
    statements.push(db.prepare(
      `UPDATE accounts SET url = u.url, method = u.method, methods = u.methods, tfa = u.tfa,
              recovery_location = u.recovery_location, workspace = u.workspace, billing = u.billing, updated_at = ?2
       FROM (SELECT json_extract(value, '$.id') AS id, json_extract(value, '$.url') AS url,
                    json_extract(value, '$.method') AS method, json_extract(value, '$.methods') AS methods,
                    json_extract(value, '$.tfa') AS tfa, json_extract(value, '$.recoveryLocation') AS recovery_location,
                    json_extract(value, '$.workspace') AS workspace, json_extract(value, '$.billing') AS billing
             FROM json_each(?1)) AS u
       WHERE accounts.id = u.id`,
    ).bind(json, now))
  }
  await db.batch(statements)
  return c.json({ created: toCreate.length, updated: toUpdate.length })
})

accounts.post('/', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  const fields = isObject(body) ? (checkAccount(body) as AccountFields | null) : null
  if (!fields) return c.json({ error: 'invalid' }, 400)

  const now = new Date().toISOString()
  const row: DbAccount = {
    id: crypto.randomUUID(), name: fields.name, url: fields.url, email: fields.email, method: fields.method,
    methods: JSON.stringify(fields.methods ?? [fields.method]), tfa: fields.tfa, recovery_location: fields.recoveryLocation,
    workspace: fields.workspace, billing: fields.billing, created_at: now, updated_at: now,
  }
  await c.env.DB.prepare(
    'INSERT INTO accounts (id, name, url, email, method, methods, tfa, recovery_location, workspace, billing, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(row.id, row.name, row.url, row.email, row.method, row.methods, row.tfa, row.recovery_location, row.workspace, row.billing, row.created_at, row.updated_at)
    .run()
  return c.json(toApi(row))
})

accounts.put('/:id', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  const fields = isObject(body) ? checkAccount(body, true) : null
  if (!isObject(body) || !fields || typeof body.updatedAt !== 'string') return c.json({ error: 'invalid' }, 400)

  const existing = await find(c.env.DB, c.req.param('id'))
  if (!existing) return c.json({ error: 'not-found' }, 404)

  // Map the checked fields onto the snake_case columns; fields that were not sent stay as stored.
  const row: DbAccount = {
    ...existing,
    name: fields.name ?? existing.name,
    url: fields.url ?? existing.url,
    email: fields.email ?? existing.email,
    ...putMethods(existing, fields),
    tfa: fields.tfa ?? existing.tfa,
    recovery_location: fields.recoveryLocation ?? existing.recovery_location,
    workspace: fields.workspace ?? existing.workspace,
    billing: fields.billing ?? existing.billing,
    updated_at: nextUpdatedAt(existing.updated_at),
  }
  // The WHERE on updated_at makes this a compare-and-swap: a stale writer changes nothing.
  const result = await c.env.DB.prepare(
    'UPDATE accounts SET name = ?, url = ?, email = ?, method = ?, methods = ?, tfa = ?, recovery_location = ?, workspace = ?, billing = ?, updated_at = ? WHERE id = ? AND updated_at = ?')
    .bind(row.name, row.url, row.email, row.method, row.methods, row.tfa, row.recovery_location, row.workspace, row.billing, row.updated_at, row.id, body.updatedAt)
    .run()
  if (result.meta.changes === 0) return c.json({ error: 'stale' }, 409)
  return c.json(toApi(row))
})

accounts.delete('/:id', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(c.req.param('id')).run()
  if (result.meta.changes === 0) return c.json({ error: 'not-found' }, 404)
  return c.json({ ok: true })
})

export default accounts
