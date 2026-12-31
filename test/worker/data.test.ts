import { env } from 'cloudflare:workers'
import { it, expect, describe, beforeEach } from 'vitest'
import type { AccountRow, ApiKeyRow } from '../../src/shared/types'
import { call, signedInCookie, CIPHERTEXT } from './helpers'

let cookie: string

beforeEach(async () => {
  for (const table of ['vault', 'api_keys', 'accounts', 'sessions']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
  cookie = await signedInCookie()
})

describe('auth', () => {
  it('every data route is 401 without a session', async () => {
    for (const [method, path] of [['GET', '/api/vault'], ['GET', '/api/keys'], ['GET', '/api/accounts'], ['POST', '/api/accounts/import']]) {
      expect((await call(method, path)).status).toBe(401)
    }
  })
})

describe('vault', () => {
  it('is null until set, then returns salt and checkValue', async () => {
    expect(await (await call('GET', '/api/vault', cookie)).json()).toBeNull()
    const body = { salt: 'c2FsdHNhbHQ=', checkValue: CIPHERTEXT }
    expect((await call('PUT', '/api/vault', cookie, body)).status).toBe(200)
    expect(await (await call('GET', '/api/vault', cookie)).json()).toEqual(body)
  })

  it('a second PUT is 409 vault-exists and changes nothing', async () => {
    const body = { salt: 'c2FsdHNhbHQ=', checkValue: CIPHERTEXT }
    await call('PUT', '/api/vault', cookie, body)
    const res = await call('PUT', '/api/vault', cookie, { salt: 'b3RoZXI=', checkValue: CIPHERTEXT })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'vault-exists' })
    expect(await (await call('GET', '/api/vault', cookie)).json()).toEqual(body)
  })

  it('rejects a bad salt or checkValue with 400', async () => {
    expect((await call('PUT', '/api/vault', cookie, { salt: '', checkValue: CIPHERTEXT })).status).toBe(400)
    expect((await call('PUT', '/api/vault', cookie, { salt: 'not base64!', checkValue: CIPHERTEXT })).status).toBe(400)
    expect((await call('PUT', '/api/vault', cookie, { salt: 'c2FsdA==', checkValue: 'plain' })).status).toBe(400)
    expect((await call('PUT', '/api/vault', cookie, 'not json')).status).toBe(400)
  })
})

describe('keys', () => {
  it('round-trips create, list, update, delete', async () => {
    const created = await call('POST', '/api/keys', cookie, { provider: '  OpenAI ', type: 'secret', ciphertext: CIPHERTEXT, extra: 1 })
    expect(created.status).toBe(200)
    const key = (await created.json()) as ApiKeyRow
    expect(key).toMatchObject({ provider: 'OpenAI', type: 'secret', ciphertext: CIPHERTEXT })
    expect(key.id).toBeTruthy()
    expect(key.createdAt).toBeTruthy()
    expect(key).not.toHaveProperty('extra')

    expect(await (await call('GET', '/api/keys', cookie)).json()).toEqual([key])

    const updated = await call('PUT', `/api/keys/${key.id}`, cookie, { type: 'public' })
    expect(await updated.json()).toEqual({ ...key, type: 'public' })

    expect((await call('DELETE', `/api/keys/${key.id}`, cookie)).status).toBe(200)
    expect(await (await call('GET', '/api/keys', cookie)).json()).toEqual([])
  })

  it('plain-text ciphertext is 400', async () => {
    const res = await call('POST', '/api/keys', cookie, { provider: 'OpenAI', type: 'secret', ciphertext: 'sk-123' })
    expect(res.status).toBe(400)
    expect(await env.DB.prepare('SELECT id FROM api_keys').first()).toBeNull()
  })

  it('rejects bad type, empty provider, non-JSON', async () => {
    expect((await call('POST', '/api/keys', cookie, { provider: 'X', type: 'private', ciphertext: CIPHERTEXT })).status).toBe(400)
    expect((await call('POST', '/api/keys', cookie, { provider: '  ', type: 'secret', ciphertext: CIPHERTEXT })).status).toBe(400)
    expect((await call('POST', '/api/keys', cookie, '{oops')).status).toBe(400)
  })

  it('PUT with a bad field is 400; PUT/DELETE on a missing id is 404', async () => {
    const key = (await (await call('POST', '/api/keys', cookie, { provider: 'X', type: 'secret', ciphertext: CIPHERTEXT })).json()) as ApiKeyRow
    expect((await call('PUT', `/api/keys/${key.id}`, cookie, { ciphertext: 'sk-123' })).status).toBe(400)
    const put = await call('PUT', '/api/keys/nope', cookie, { type: 'public' })
    expect(put.status).toBe(404)
    expect(await put.json()).toEqual({ error: 'not-found' })
    expect((await call('DELETE', '/api/keys/nope', cookie)).status).toBe(404)
  })
})

describe('accounts', () => {
  const account = { name: 'GitHub', url: 'https://github.com', email: 'me@example.com', method: 'google' }

  it('round-trips create, update, delete', async () => {
    const created = await call('POST', '/api/accounts', cookie, { ...account, name: '  Git   Hub ' })
    expect(created.status).toBe(200)
    const row = (await created.json()) as AccountRow
    expect(row).toMatchObject({ name: 'Git Hub', url: account.url, email: account.email, method: 'google' })
    expect(row.createdAt).toBeTruthy()
    expect(row.updatedAt).toBeTruthy()

    const updated = (await (await call('PUT', `/api/accounts/${row.id}`, cookie, { method: 'github', url: '', updatedAt: row.updatedAt })).json()) as AccountRow
    expect(updated).toMatchObject({ id: row.id, method: 'github', url: '', name: 'Git Hub', createdAt: row.createdAt })

    expect((await call('DELETE', `/api/accounts/${row.id}`, cookie)).status).toBe(200)
    expect(await (await call('GET', '/api/accounts', cookie)).json()).toEqual([])
  })

  it('stores and returns methods, 2FA and recovery details', async () => {
    const body = { ...account, methods: ['github', 'passkey'], tfa: 'key', recoveryLocation: 'Safe', workspace: 'Team', billing: 'Visa' }
    const row = (await (await call('POST', '/api/accounts', cookie, body)).json()) as AccountRow
    expect(row).toMatchObject({ method: 'github', methods: ['github', 'passkey'], tfa: 'key', recoveryLocation: 'Safe', workspace: 'Team', billing: 'Visa' })
    const list = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(list[0]).toMatchObject({ methods: ['github', 'passkey'], tfa: 'key', recoveryLocation: 'Safe' })
    const put = (await (await call('PUT', `/api/accounts/${row.id}`, cookie, { tfa: 'app', methods: ['apple'], updatedAt: row.updatedAt })).json()) as AccountRow
    expect(put).toMatchObject({ method: 'apple', methods: ['apple'], tfa: 'app', workspace: 'Team' })
  })

  it('an old-style body gets methods [method] and tfa unknown', async () => {
    const row = (await (await call('POST', '/api/accounts', cookie, account)).json()) as AccountRow
    expect(row).toMatchObject({ method: 'google', methods: ['google'], tfa: 'unknown', recoveryLocation: '', workspace: '', billing: '' })
  })

  it('a row saved before v2 (methods NULL) reads as [method] and tfa unknown', async () => {
    await env.DB.prepare("INSERT INTO accounts (id, name, url, email, method, created_at, updated_at) VALUES ('old', 'Old', '', 'o@x.com', 'apple', 't', 't')").run()
    const rows = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(rows[0]).toMatchObject({ id: 'old', method: 'apple', methods: ['apple'], tfa: 'unknown', recoveryLocation: '', workspace: '', billing: '' })
  })

  it('rejects bad methods, 2FA and over-long details', async () => {
    for (const bad of [{ methods: [] }, { methods: ['fax'] }, { methods: 'google' }, { tfa: 'fax' }, { workspace: 'x'.repeat(201) }, { billing: 5 }]) {
      expect((await call('POST', '/api/accounts', cookie, { ...account, ...bad })).status).toBe(400)
    }
  })

  it('PUT with only method keeps the stored methods, or puts a new method first', async () => {
    const body = { ...account, methods: ['github', 'passkey'] }
    const row = (await (await call('POST', '/api/accounts', cookie, body)).json()) as AccountRow
    const same = (await (await call('PUT', `/api/accounts/${row.id}`, cookie, { method: 'passkey', updatedAt: row.updatedAt })).json()) as AccountRow
    expect(same.methods).toEqual(['github', 'passkey'])
    const added = (await (await call('PUT', `/api/accounts/${row.id}`, cookie, { method: 'apple', updatedAt: same.updatedAt })).json()) as AccountRow
    expect(added).toMatchObject({ method: 'apple', methods: ['apple', 'github', 'passkey'] })
  })

  it('a stored methods list with junk entries reads as the valid ones, else [method]', async () => {
    const insert = (id: string, methods: string) => env.DB.prepare("INSERT INTO accounts (id, name, url, email, method, methods, created_at, updated_at) VALUES (?, ?, '', 'o@x.com', 'apple', ?, 't', 't')").bind(id, id, methods).run()
    await insert('a', '["fax","github"]')
    await insert('b', '["fax"]')
    const rows = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(rows.find((r) => r.id === 'a')).toMatchObject({ method: 'github', methods: ['github'] })
    expect(rows.find((r) => r.id === 'b')).toMatchObject({ method: 'apple', methods: ['apple'] })
  })

  it('lists sorted by name, ignoring case', async () => {
    for (const name of ['banana', 'Cherry', 'apple']) {
      await call('POST', '/api/accounts', cookie, { ...account, name })
    }
    const rows = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(rows.map((r) => r.name)).toEqual(['apple', 'banana', 'Cherry'])
  })

  it('unknown method is 400', async () => {
    expect((await call('POST', '/api/accounts', cookie, { ...account, method: 'myspace' })).status).toBe(400)
    const row = (await (await call('POST', '/api/accounts', cookie, account)).json()) as AccountRow
    expect((await call('PUT', `/api/accounts/${row.id}`, cookie, { method: 'myspace', updatedAt: row.updatedAt })).status).toBe(400)
  })

  it('rejects empty name or email, and non-JSON', async () => {
    expect((await call('POST', '/api/accounts', cookie, { ...account, name: ' ' })).status).toBe(400)
    expect((await call('POST', '/api/accounts', cookie, { ...account, email: '' })).status).toBe(400)
    expect((await call('POST', '/api/accounts', cookie, 'nope')).status).toBe(400)
  })

  it('PUT needs updatedAt, and a second PUT with the same old updatedAt is 409 stale', async () => {
    const row = (await (await call('POST', '/api/accounts', cookie, account)).json()) as AccountRow
    expect((await call('PUT', `/api/accounts/${row.id}`, cookie, { workspace: 'none sent' })).status).toBe(400)
    const first = await call('PUT', `/api/accounts/${row.id}`, cookie, { workspace: 'First', updatedAt: row.updatedAt })
    expect(first.status).toBe(200)
    const second = await call('PUT', `/api/accounts/${row.id}`, cookie, { workspace: 'Second', updatedAt: row.updatedAt })
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ error: 'stale' })
    const list = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(list[0].workspace).toBe('First')
  })

  it('PUT/DELETE on a missing id is 404', async () => {
    const put = await call('PUT', '/api/accounts/nope', cookie, { url: 'x', updatedAt: 't' })
    expect(put.status).toBe(404)
    expect(await put.json()).toEqual({ error: 'not-found' })
    expect((await call('DELETE', '/api/accounts/nope', cookie)).status).toBe(404)
  })
})

describe('accounts import', () => {
  const rows = [
    { name: 'GitHub', url: 'https://github.com', email: 'a@x.com', method: 'google' },
    { name: 'OpenAI', url: 'https://openai.com', email: 'a@x.com', method: 'email' },
  ]

  it('importing the same rows twice: second call updates instead of creating', async () => {
    const first = await call('POST', '/api/accounts/import', cookie, rows)
    expect(await first.json()).toEqual({ created: 2, updated: 0 })
    const second = await call('POST', '/api/accounts/import', cookie, rows.map((r) => ({ ...r, name: r.name.toUpperCase() })))
    expect(await second.json()).toEqual({ created: 0, updated: 2 })
    expect(((await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]).length).toBe(2)
  })

  it('a blank imported url keeps the saved one', async () => {
    await call('POST', '/api/accounts/import', cookie, rows)
    await call('POST', '/api/accounts/import', cookie, [{ ...rows[0], url: '', method: 'github' }])
    const list = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(list.find((r) => r.name === 'GitHub')).toMatchObject({ url: 'https://github.com', method: 'google', methods: ['google', 'github'] })
  })

  it('imports the new fields, and an old-style row keeps richer stored values', async () => {
    const rich = { ...rows[0], methods: ['github', 'passkey'], tfa: 'app', recoveryLocation: 'Safe', workspace: 'Team', billing: 'Visa' }
    expect(await (await call('POST', '/api/accounts/import', cookie, [rich])).json()).toEqual({ created: 1, updated: 0 })
    await call('POST', '/api/accounts/import', cookie, [{ ...rows[0], method: 'email' }])
    const list = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(list[0]).toMatchObject({ method: 'github', methods: ['github', 'passkey', 'email'], tfa: 'app', recoveryLocation: 'Safe', workspace: 'Team', billing: 'Visa' })
  })

  it('one invalid row is 400 with its index and nothing is written', async () => {
    const res = await call('POST', '/api/accounts/import', cookie, [rows[0], { ...rows[1], method: 'myspace' }])
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid-row', row: 1 })
    expect(await env.DB.prepare('SELECT id FROM accounts').first()).toBeNull()
  })

  it('an empty array is 200 with nothing created or updated', async () => {
    const res = await call('POST', '/api/accounts/import', cookie, [])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ created: 0, updated: 0 })
  })

  it('imports 200 rows in one go, then updates the same 200', async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ name: 'Site' + i, url: '', email: 'a@x.com', method: 'email' }))
    const first = await call('POST', '/api/accounts/import', cookie, many)
    expect(await first.json()).toEqual({ created: 200, updated: 0 })
    const second = await call('POST', '/api/accounts/import', cookie, many.map((r) => ({ ...r, method: 'google' })))
    expect(await second.json()).toEqual({ created: 0, updated: 200 })
    const list = (await (await call('GET', '/api/accounts', cookie)).json()) as AccountRow[]
    expect(list.length).toBe(200)
    expect(list.every((r) => r.methods.join() === 'email,google')).toBe(true)
    expect(new Set(list.map((r) => r.id)).size).toBe(200)
  })

  it('a body that is not an array is 400', async () => {
    expect((await call('POST', '/api/accounts/import', cookie, { rows })).status).toBe(400)
  })
})
