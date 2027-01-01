import { Hono } from 'hono'
import { normalizeProvider } from '../../shared/providers'
import type { Database, PreparedStatement } from '../../server/db'
import type { Env } from '../index'
import {
  MAX_CHECK_VALUE,
  MAX_NAME,
  MAX_RESTORE_BYTES,
  MAX_RESTORE_ROWS,
  PAYLOAD_TOO_LARGE,
  checkAccount,
  checkBlob,
  chunkJsonByBytes,
  isBase64,
  isCiphertext,
  isObject,
  readJson,
  type AccountFields,
} from '../validate'

const restore = new Hono<{ Bindings: Env }>()

const MAX_ID = 100

type Provider = { id: string; name: string; meta: string; createdAt: string; updatedAt: string }
type Credential = { id: string; providerId: string; data: string; createdAt: string; updatedAt: string }
type Account = AccountFields & { id: string; createdAt: string; updatedAt: string }

// A short, non-empty id.
const cleanId = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= MAX_ID ? v : null)

// Only the exact text that toISOString() makes, so comparing two of them as plain text is safe.
function cleanDate(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const time = Date.parse(v)
  return Number.isNaN(time) || new Date(time).toISOString() !== v ? null : v
}

// Check one row; returns the cleaned row or null. Rules match the normal POST routes.
function checkProvider(o: unknown): Provider | null {
  if (!isObject(o)) return null
  const id = cleanId(o.id)
  const name = typeof o.name === 'string' ? normalizeProvider(o.name) : ''
  const createdAt = cleanDate(o.createdAt)
  const updatedAt = cleanDate(o.updatedAt)
  if (!id || !name || name.length > MAX_NAME || checkBlob(o.meta) !== 'ok' || !createdAt || !updatedAt) return null
  return { id, name, meta: o.meta as string, createdAt, updatedAt }
}

function checkCredential(o: unknown): Credential | null {
  if (!isObject(o)) return null
  const id = cleanId(o.id)
  const providerId = cleanId(o.providerId)
  const createdAt = cleanDate(o.createdAt)
  const updatedAt = cleanDate(o.updatedAt)
  if (!id || !providerId || checkBlob(o.data) !== 'ok' || !createdAt || !updatedAt) return null
  return { id, providerId, data: o.data as string, createdAt, updatedAt }
}

function checkAccountRow(o: unknown): Account | null {
  if (!isObject(o)) return null
  const id = cleanId(o.id)
  const fields = checkAccount(o) as AccountFields | null
  const createdAt = cleanDate(o.createdAt)
  const updatedAt = cleanDate(o.updatedAt)
  if (!id || !fields || !createdAt || !updatedAt) return null
  return { ...fields, id, createdAt, updatedAt }
}

// Check a whole list; null if it is not a list or any row is bad, or ids repeat.
function checkList<T extends { id: string }>(list: unknown, check: (o: unknown) => T | null): T[] | null {
  if (!Array.isArray(list)) return null
  const rows: T[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const row = check(item)
    if (!row || seen.has(row.id)) return null
    seen.add(row.id)
    rows.push(row)
  }
  return rows
}

// Split the rows into new ones and ones that replace an older stored row (newer updatedAt wins; a tie keeps the stored row).
function plan<T extends { id: string; updatedAt: string }>(rows: T[], stored: Map<string, string>) {
  const toInsert: T[] = []
  const toUpdate: T[] = []
  for (const row of rows) {
    const old = stored.get(row.id)
    if (old === undefined) toInsert.push(row)
    else if (row.updatedAt > old) toUpdate.push(row)
  }
  return { toInsert, toUpdate }
}

async function storedDates(db: Database, table: string): Promise<Map<string, string>> {
  const { results } = await db.prepare(`SELECT id, updated_at FROM ${table}`).all<{ id: string; updated_at: string }>()
  return new Map(results.map((r) => [r.id, r.updated_at]))
}

// One statement per byte-bounded slice of rows: the slice travels as JSON text and json_each unpacks it.
function inChunks<T>(rows: T[], sql: string, db: Database, toJson: (r: T) => unknown): PreparedStatement[] {
  return chunkJsonByBytes(rows, toJson).map((json) => db.prepare(sql).bind(json))
}

const field = (name: string) => `json_extract(value, '$.${name}')`

restore.post('/', async (c) => {
  const body = await readJson(c.req.raw, MAX_RESTORE_BYTES)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!isObject(body)) return c.json({ error: 'invalid' }, 400)
  const { vault } = body
  if (!isObject(vault) || !isBase64(vault.salt) || !isCiphertext(vault.checkValue) || vault.checkValue.length > MAX_CHECK_VALUE) {
    return c.json({ error: 'invalid' }, 400)
  }
  if ([body.providers, body.credentials, body.accounts].some((l) => Array.isArray(l) && l.length > MAX_RESTORE_ROWS)) {
    return c.json({ error: 'too-many-rows' }, 400)
  }
  const providers = checkList(body.providers, checkProvider)
  const credentials = checkList(body.credentials, checkCredential)
  const accounts = checkList(body.accounts, checkAccountRow)
  if (!providers || !credentials || !accounts) return c.json({ error: 'invalid' }, 400)
  if (providers.length + credentials.length + accounts.length > MAX_RESTORE_ROWS) return c.json({ error: 'too-many-rows' }, 400)

  // Never mix two vaults: an existing vault must have the same salt and check value.
  const db = c.env.DB
  const existingVault = await db.prepare('SELECT salt, check_value FROM vault WHERE id = 1').first<{ salt: string; check_value: string }>()
  if (existingVault && (existingVault.salt !== vault.salt || existingVault.check_value !== vault.checkValue)) return c.json({ error: 'different-vault' }, 409)

  // Every credential needs its provider, in the backup or already stored.
  const storedProviders = await storedDates(db, 'providers')
  const providerIds = new Set([...storedProviders.keys(), ...providers.map((p) => p.id)])
  if (credentials.some((cr) => !providerIds.has(cr.providerId))) return c.json({ error: 'invalid' }, 400)

  const p = plan(providers, storedProviders)
  const cr = plan(credentials, await storedDates(db, 'credentials_v2'))
  const a = plan(accounts, await storedDates(db, 'accounts'))

  // Everything in one batch: all of it is written, or none of it. Providers go before their credentials.
  const statements: PreparedStatement[] = []
  if (!existingVault) {
    statements.push(db.prepare('INSERT INTO vault (id, salt, check_value) VALUES (1, ?, ?)').bind(vault.salt, vault.checkValue))
  }
  statements.push(
    ...inChunks(p.toInsert, `INSERT INTO providers (id, name, meta, created_at, updated_at)
      SELECT ${field('id')}, ${field('name')}, ${field('meta')}, ${field('createdAt')}, ${field('updatedAt')} FROM json_each(?1)`, db, (r) => r),
    ...inChunks(p.toUpdate, `UPDATE providers SET name = u.name, meta = u.meta, updated_at = u.updated_at
      FROM (SELECT ${field('id')} AS id, ${field('name')} AS name, ${field('meta')} AS meta, ${field('updatedAt')} AS updated_at FROM json_each(?1)) AS u
      WHERE providers.id = u.id`, db, (r) => r),
    ...inChunks(cr.toInsert, `INSERT INTO credentials_v2 (id, provider_id, data, created_at, updated_at)
      SELECT ${field('id')}, ${field('providerId')}, ${field('data')}, ${field('createdAt')}, ${field('updatedAt')} FROM json_each(?1)`, db, (r) => r),
    ...inChunks(cr.toUpdate, `UPDATE credentials_v2 SET provider_id = u.provider_id, data = u.data, updated_at = u.updated_at
      FROM (SELECT ${field('id')} AS id, ${field('providerId')} AS provider_id, ${field('data')} AS data, ${field('updatedAt')} AS updated_at FROM json_each(?1)) AS u
      WHERE credentials_v2.id = u.id`, db, (r) => r),
  )
  const accountJson = (r: Account) => ({ ...r, methods: JSON.stringify(r.methods ?? [r.method]) })
  const accountColumns = ['id', 'name', 'url', 'email', 'method', 'methods', 'tfa', 'recoveryLocation', 'workspace', 'billing', 'createdAt', 'updatedAt']
  statements.push(
    ...inChunks(a.toInsert, `INSERT INTO accounts (id, name, url, email, method, methods, tfa, recovery_location, workspace, billing, created_at, updated_at)
      SELECT ${accountColumns.map(field).join(', ')} FROM json_each(?1)`, db, accountJson),
    ...inChunks(a.toUpdate, `UPDATE accounts SET name = u.name, url = u.url, email = u.email, method = u.method, methods = u.methods, tfa = u.tfa,
        recovery_location = u.recovery_location, workspace = u.workspace, billing = u.billing, updated_at = u.updated_at
      FROM (SELECT ${field('id')} AS id, ${field('name')} AS name, ${field('url')} AS url, ${field('email')} AS email, ${field('method')} AS method,
        ${field('methods')} AS methods, ${field('tfa')} AS tfa, ${field('recoveryLocation')} AS recovery_location,
        ${field('workspace')} AS workspace, ${field('billing')} AS billing, ${field('updatedAt')} AS updated_at FROM json_each(?1)) AS u
      WHERE accounts.id = u.id`, db, accountJson),
  )
  try {
    await db.batch(statements)
  } catch (err) {
    if (!existingVault && /UNIQUE|PRIMARY KEY/i.test(String(err))) return c.json({ error: 'different-vault' }, 409)
    throw err
  }

  const created = p.toInsert.length + cr.toInsert.length + a.toInsert.length
  const updated = p.toUpdate.length + cr.toUpdate.length + a.toUpdate.length
  return c.json({ created, updated })
})

export default restore
