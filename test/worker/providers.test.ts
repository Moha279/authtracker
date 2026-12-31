import { env } from 'cloudflare:workers'
import { it, expect, describe, beforeEach } from 'vitest'
import type { CredentialRow, ProviderRow } from '../../src/shared/types'
import { call, signedInCookie, CIPHERTEXT } from './helpers'

let cookie: string
const OTHER = 'v1.BBBBBBBBBBBBBBBB.b3RoZXI='

beforeEach(async () => {
  for (const table of ['credentials_v2', 'providers', 'sessions']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
  cookie = await signedInCookie()
})

const makeProvider = async (name = 'Stripe') =>
  (await (await call('POST', '/api/providers', cookie, { name, meta: CIPHERTEXT })).json()) as ProviderRow

describe('auth', () => {
  it('every provider and credential route is 401 without a session', async () => {
    for (const [method, path] of [
      ['GET', '/api/providers'], ['POST', '/api/providers'], ['PUT', '/api/providers/x'], ['DELETE', '/api/providers/x'],
      ['GET', '/api/credentials'], ['POST', '/api/credentials'], ['PUT', '/api/credentials/x'], ['DELETE', '/api/credentials/x'],
    ]) {
      expect((await call(method, path)).status, `${method} ${path}`).toBe(401)
    }
  })
})

describe('providers', () => {
  it('round-trips create, list, update, delete', async () => {
    const created = await call('POST', '/api/providers', cookie, { name: '  Stripe  ', meta: CIPHERTEXT, extra: 1 })
    expect(created.status).toBe(200)
    const p = (await created.json()) as ProviderRow
    expect(p).toMatchObject({ name: 'Stripe', meta: CIPHERTEXT })
    expect(p.id).toBeTruthy()
    expect(p.createdAt).toBe(p.updatedAt)
    expect(p).not.toHaveProperty('extra')

    expect(await (await call('GET', '/api/providers', cookie)).json()).toEqual([p])

    const upd = await call('PUT', `/api/providers/${p.id}`, cookie, { name: 'Stripe Inc', updatedAt: p.updatedAt })
    expect(upd.status).toBe(200)
    const next = (await upd.json()) as ProviderRow
    expect(next).toMatchObject({ id: p.id, name: 'Stripe Inc', meta: CIPHERTEXT, createdAt: p.createdAt })
    expect(next.updatedAt).not.toBe(p.updatedAt)

    expect((await call('DELETE', `/api/providers/${p.id}`, cookie)).status).toBe(200)
    expect((await call('DELETE', `/api/providers/${p.id}`, cookie)).status).toBe(404)
    expect(await (await call('GET', '/api/providers', cookie)).json()).toEqual([])
  })

  it('rejects an empty name, plaintext meta and non-object bodies with 400 invalid', async () => {
    for (const body of [{ name: '   ', meta: CIPHERTEXT }, { name: 'X', meta: 'plain' }, { name: 5, meta: CIPHERTEXT }, { meta: CIPHERTEXT }, 'not json']) {
      const res = await call('POST', '/api/providers', cookie, body)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid' })
    }
  })

  it('meta over 32768 chars is 400 too-large; exactly 32768 is accepted', async () => {
    const big = (n: number) => `v1.AAAA.${'A'.repeat(n - 8)}`
    const res = await call('POST', '/api/providers', cookie, { name: 'X', meta: big(32_769) })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'too-large' })
    expect((await call('POST', '/api/providers', cookie, { name: 'X', meta: big(32_768) })).status).toBe(200)
  })

  it('PUT with a missing id is 404, a missing updatedAt is 400, and nothing to change is 400', async () => {
    const p = await makeProvider()
    expect((await call('PUT', '/api/providers/nope', cookie, { name: 'A', updatedAt: p.updatedAt })).status).toBe(404)
    expect((await call('PUT', `/api/providers/${p.id}`, cookie, { name: 'A' })).status).toBe(400)
    expect((await call('PUT', `/api/providers/${p.id}`, cookie, { updatedAt: p.updatedAt })).status).toBe(400)
  })

  it('stale: the second PUT with the same old updatedAt is 409 and changes nothing', async () => {
    const p = await makeProvider()
    expect((await call('PUT', `/api/providers/${p.id}`, cookie, { name: 'First', updatedAt: p.updatedAt })).status).toBe(200)
    const second = await call('PUT', `/api/providers/${p.id}`, cookie, { name: 'Second', updatedAt: p.updatedAt })
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ error: 'stale' })
    const [stored] = (await (await call('GET', '/api/providers', cookie)).json()) as ProviderRow[]
    expect(stored.name).toBe('First')
  })

  it('deleting a provider removes its credentials but not other providers ones', async () => {
    const a = await makeProvider('A')
    const b = await makeProvider('B')
    await call('POST', '/api/credentials', cookie, { providerId: a.id, data: CIPHERTEXT })
    await call('POST', '/api/credentials', cookie, { providerId: a.id, data: CIPHERTEXT })
    const keep = (await (await call('POST', '/api/credentials', cookie, { providerId: b.id, data: CIPHERTEXT })).json()) as CredentialRow

    expect((await call('DELETE', `/api/providers/${a.id}`, cookie)).status).toBe(200)
    const left = (await (await call('GET', '/api/credentials', cookie)).json()) as CredentialRow[]
    expect(left.map((c) => c.id)).toEqual([keep.id])
  })
})

describe('credentials', () => {
  it('round-trips create, list, update, delete', async () => {
    const p = await makeProvider()
    const created = await call('POST', '/api/credentials', cookie, { providerId: p.id, data: CIPHERTEXT, extra: 1 })
    expect(created.status).toBe(200)
    const c = (await created.json()) as CredentialRow
    expect(c).toMatchObject({ providerId: p.id, data: CIPHERTEXT })
    expect(c.createdAt).toBe(c.updatedAt)
    expect(c).not.toHaveProperty('extra')

    expect(await (await call('GET', '/api/credentials', cookie)).json()).toEqual([c])

    const upd = await call('PUT', `/api/credentials/${c.id}`, cookie, { data: OTHER, updatedAt: c.updatedAt })
    expect(upd.status).toBe(200)
    const next = (await upd.json()) as CredentialRow
    expect(next).toMatchObject({ id: c.id, providerId: p.id, data: OTHER, createdAt: c.createdAt })
    expect(next.updatedAt).not.toBe(c.updatedAt)

    expect((await call('DELETE', `/api/credentials/${c.id}`, cookie)).status).toBe(200)
    expect((await call('DELETE', `/api/credentials/${c.id}`, cookie)).status).toBe(404)
  })

  it('plaintext data is 400 invalid', async () => {
    const p = await makeProvider()
    const res = await call('POST', '/api/credentials', cookie, { providerId: p.id, data: 'sk_live_x' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid' })
    const c = (await (await call('POST', '/api/credentials', cookie, { providerId: p.id, data: CIPHERTEXT })).json()) as CredentialRow
    expect((await call('PUT', `/api/credentials/${c.id}`, cookie, { data: 'sk_live_x', updatedAt: c.updatedAt })).status).toBe(400)
  })

  it('data over 32768 chars is 400 too-large', async () => {
    const p = await makeProvider()
    const big = `v1.AAAA.${'A'.repeat(32_769 - 8)}`
    const res = await call('POST', '/api/credentials', cookie, { providerId: p.id, data: big })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'too-large' })
  })

  it('an unknown providerId is 404 not-found', async () => {
    const res = await call('POST', '/api/credentials', cookie, { providerId: 'nope', data: CIPHERTEXT })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not-found' })
    expect((await call('POST', '/api/credentials', cookie, { data: CIPHERTEXT })).status).toBe(400)
  })

  it('stale: two PUTs with the same old updatedAt -> first 200, second 409, stored data is the first', async () => {
    const p = await makeProvider()
    const c = (await (await call('POST', '/api/credentials', cookie, { providerId: p.id, data: CIPHERTEXT })).json()) as CredentialRow
    expect((await call('PUT', `/api/credentials/${c.id}`, cookie, { data: OTHER, updatedAt: c.updatedAt })).status).toBe(200)
    const second = await call('PUT', `/api/credentials/${c.id}`, cookie, { data: 'v1.CCCCCCCCCCCCCCCC.dGhpcmQ=', updatedAt: c.updatedAt })
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ error: 'stale' })
    const [stored] = (await (await call('GET', '/api/credentials', cookie)).json()) as CredentialRow[]
    expect(stored.data).toBe(OTHER)
  })

  it('PUT on a missing id is 404; missing updatedAt is 400', async () => {
    expect((await call('PUT', '/api/credentials/nope', cookie, { data: CIPHERTEXT, updatedAt: 'x' })).status).toBe(404)
    const p = await makeProvider()
    const c = (await (await call('POST', '/api/credentials', cookie, { providerId: p.id, data: CIPHERTEXT })).json()) as CredentialRow
    expect((await call('PUT', `/api/credentials/${c.id}`, cookie, { data: OTHER })).status).toBe(400)
  })
})
