import { env, exports } from 'cloudflare:workers'
import { it, expect, describe, beforeEach } from 'vitest'
import { call, signedInCookie, CIPHERTEXT } from './helpers'

let cookie: string
const OTHER = 'v1.BBBBBBBBBBBBBBBB.b3RoZXI='
const VAULT = { salt: 'c2FsdHNhbHRzYWx0MTI=', checkValue: CIPHERTEXT }
const T1 = '2026-01-01T00:00:00.000Z'
const T2 = '2026-02-01T00:00:00.000Z'

const provider = (id = 'p1', over = {}) => ({ id, name: 'Stripe', meta: CIPHERTEXT, createdAt: T1, updatedAt: T1, ...over })
const credential = (id = 'c1', providerId = 'p1', over = {}) => ({ id, providerId, data: CIPHERTEXT, createdAt: T1, updatedAt: T1, ...over })
const account = (id = 'a1', over = {}) => ({
  id, name: 'Netflix', url: '', email: 'me@x.com', method: 'google', methods: ['google', 'email'], tfa: 'app',
  recoveryLocation: 'Safe', workspace: '', billing: '', createdAt: T1, updatedAt: T1, ...over,
})
const backup = (over: Record<string, unknown> = {}) => ({
  vault: VAULT, providers: [provider()], credentials: [credential()], accounts: [account()], ...over,
})

const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n

beforeEach(async () => {
  for (const table of ['credentials_v2', 'providers', 'accounts', 'vault', 'sessions', 'access_tokens']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
  cookie = await signedInCookie()
})

describe('restore', () => {
  it('is 401 without a session', async () => {
    expect((await call('POST', '/api/restore', undefined, backup())).status).toBe(401)
  })

  it('writes the vault and every row into an empty instance', async () => {
    const res = await call('POST', '/api/restore', cookie, backup())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ created: 3, updated: 0 })
    expect(await (await call('GET', '/api/vault', cookie)).json()).toEqual(VAULT)
    expect(await (await call('GET', '/api/providers', cookie)).json()).toEqual([provider()])
    expect(await (await call('GET', '/api/credentials', cookie)).json()).toEqual([credential()])
    expect(await (await call('GET', '/api/accounts', cookie)).json()).toEqual([account()])
  })

  it('refuses a different vault with 409 and writes nothing', async () => {
    await env.DB.prepare('INSERT INTO vault (id, salt, check_value) VALUES (1, ?, ?)').bind('b3RoZXJzYWx0MTIzNA==', OTHER).run()
    const res = await call('POST', '/api/restore', cookie, backup())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'different-vault' })
    expect(await count('providers')).toBe(0)
    expect(await count('credentials_v2')).toBe(0)
    expect(await count('accounts')).toBe(0)
  })

  it('refuses the same salt with a different check value, leaving the vault row unchanged', async () => {
    await env.DB.prepare('INSERT INTO vault (id, salt, check_value) VALUES (1, ?, ?)').bind(VAULT.salt, OTHER).run()
    const res = await call('POST', '/api/restore', cookie, backup())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'different-vault' })
    expect(await env.DB.prepare('SELECT salt, check_value FROM vault').all()).toMatchObject({ results: [{ salt: VAULT.salt, check_value: OTHER }] })
    expect(await count('providers')).toBe(0)
  })

  it('leaves the existing vault row unchanged after a different-salt 409', async () => {
    await env.DB.prepare('INSERT INTO vault (id, salt, check_value) VALUES (1, ?, ?)').bind('b3RoZXJzYWx0MTIzNA==', OTHER).run()
    await call('POST', '/api/restore', cookie, backup())
    expect(await env.DB.prepare('SELECT salt, check_value FROM vault').all()).toMatchObject({ results: [{ salt: 'b3RoZXJzYWx0MTIzNA==', check_value: OTHER }] })
  })

  it('refuses a bearer access token (session only)', async () => {
    const made = (await (await call('POST', '/api/access-tokens', cookie, { label: 'x' })).json()) as { token: string }
    const res = await exports.default.fetch('http://example.com/api/restore', {
      method: 'POST', headers: { authorization: `Bearer ${made.token}`, 'content-type': 'application/json' }, body: JSON.stringify(backup()),
    })
    expect(res.status).toBe(401)
    expect(await count('vault')).toBe(0)
  })

  it('merges into the same vault: newer wins, same age is kept, new ids are added', async () => {
    await call('POST', '/api/restore', cookie, backup())
    const res = await call('POST', '/api/restore', cookie, {
      vault: VAULT,
      providers: [provider('p1', { name: 'Stripe 2', meta: OTHER, updatedAt: T2 }), provider('p2', { name: 'Resend' })],
      credentials: [credential('c1', 'p1', { data: OTHER, updatedAt: T1 }), credential('c2', 'p2')],
      accounts: [account('a1', { name: 'Older', updatedAt: '2025-01-01T00:00:00.000Z' }), account('a2', { name: 'Hulu' })],
    })
    expect(await res.json()).toEqual({ created: 3, updated: 1 })
    const providers = (await (await call('GET', '/api/providers', cookie)).json()) as { id: string; name: string; meta: string; updatedAt: string }[]
    expect(providers.find((p) => p.id === 'p1')).toMatchObject({ name: 'Stripe 2', meta: OTHER, updatedAt: T2 })
    const creds = (await (await call('GET', '/api/credentials', cookie)).json()) as { id: string; data: string }[]
    expect(creds.find((c) => c.id === 'c1')!.data).toBe(CIPHERTEXT)
    const accounts = (await (await call('GET', '/api/accounts', cookie)).json()) as { name: string }[]
    expect(accounts.map((a) => a.name).sort()).toEqual(['Hulu', 'Netflix'])
  })

  it('keeps the methods list and method = methods[0] on accounts', async () => {
    await call('POST', '/api/restore', cookie, backup({ accounts: [account('a1', { method: 'email', methods: ['email', 'github'] })] }))
    const [a] = (await (await call('GET', '/api/accounts', cookie)).json()) as { method: string; methods: string[] }[]
    expect(a).toMatchObject({ method: 'email', methods: ['email', 'github'] })
  })

  it('accepts a credential whose provider is already in the database', async () => {
    await call('POST', '/api/restore', cookie, backup())
    const res = await call('POST', '/api/restore', cookie, { vault: VAULT, providers: [], credentials: [credential('c9', 'p1')], accounts: [] })
    expect(res.status).toBe(200)
    expect(await count('credentials_v2')).toBe(2)
  })

  it('rejects the whole restore (nothing written) when any row is invalid', async () => {
    const bad: Record<string, unknown>[] = [
      backup({ credentials: [credential(), credential('c2', 'missing')] }),
      backup({ providers: [provider(), provider('p2', { meta: 'plain' })] }),
      backup({ providers: [provider(), provider('p2', { name: '  ' })] }),
      backup({ providers: [provider(), provider('p2', { meta: 'v1.AAAA.' + 'A'.repeat(32_800) })] }),
      backup({ credentials: [credential(), credential('c2', 'p1', { data: 'nope' })] }),
      backup({ accounts: [account(), account('a2', { methods: ['nope'] })] }),
      backup({ accounts: [account(), account('a2', { email: '' })] }),
      backup({ providers: [provider(), provider('p2', { updatedAt: 'yesterday' })] }),
      backup({ providers: [provider(), provider()] }),
      backup({ vault: { salt: '!!', checkValue: CIPHERTEXT } }),
      backup({ vault: undefined }),
      backup({ accounts: 'x' }),
    ]
    for (const body of bad) {
      const res = await call('POST', '/api/restore', cookie, body)
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400)
      expect(await count('providers')).toBe(0)
      expect(await count('accounts')).toBe(0)
      expect(await count('vault')).toBe(0)
    }
    expect((await call('POST', '/api/restore', cookie, 'not json')).status).toBe(400)
  })

  it('rejects more than 10,000 rows', async () => {
    const accounts = Array.from({ length: 10_001 }, (_, i) => account(`a${i}`))
    const res = await call('POST', '/api/restore', cookie, backup({ providers: [], credentials: [], accounts }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'too-many-rows' })
    expect(await count('vault')).toBe(0)
  })

  it('rejects oversized restore bodies with 413', async () => {
    const res = await exports.default.fetch('http://example.com/api/restore', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'content-length': String(11 * 1024 * 1024) },
      body: JSON.stringify(backup()),
    })
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ error: 'too-large' })
    expect(await count('vault')).toBe(0)
  })

  it('chunks large credentials by byte size so restore succeeds past 500 KB', async () => {
    const bigCipher = `v1.AAAAAAAAAAAAAAAA.${'A'.repeat(30_000)}`
    const credentials = Array.from({ length: 25 }, (_, i) => credential(`c${i}`, 'p1', { data: bigCipher }))
    const res = await call('POST', '/api/restore', cookie, backup({ credentials }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ created: 27, updated: 0 })
    expect(await count('credentials_v2')).toBe(25)
  })
})
