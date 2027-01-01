import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSession } from '../../src/worker/session'
import {
  MAX_CHECK_VALUE,
  MAX_CIPHERTEXT,
  MAX_EMAIL,
  MAX_IMPORT_ROWS,
  MAX_NAME,
  MAX_REQUEST_BYTES,
  MAX_SALT,
  MAX_URL,
} from '../../src/worker/validate'
import { CIPHERTEXT, call, signedInCookie } from './helpers'

beforeEach(async () => {
  for (const table of ['credentials', 'sessions', 'device_codes', 'challenges', 'accounts', 'api_keys', 'vault']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
})

describe('worker security guards', () => {
  it('sets no-store, nosniff, and no-referrer on API responses', async () => {
    const res = await exports.default.fetch('http://example.com/api/health')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('enforces Origin check on mutating API calls while allowing matching or absent Origin', async () => {
    const blocked = await exports.default.fetch('http://example.com/api/auth/register/options', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ setupSecret: env.SETUP_SECRET }),
    })
    expect(blocked.status).toBe(403)
    expect(await blocked.json()).toEqual({ error: 'forbidden-origin' })

    const allowed = await exports.default.fetch('http://example.com/api/auth/register/options', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: env.RP_ORIGIN },
      body: JSON.stringify({ setupSecret: env.SETUP_SECRET }),
    })
    expect(allowed.status).toBe(200)
  })

  it('failure limiter ignores GET and logout, and includes Retry-After on 429', async () => {
    const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.50' }
    const wrong = () =>
      exports.default.fetch('http://example.com/api/auth/register/options', {
        method: 'POST',
        headers,
        body: JSON.stringify({ setupSecret: 'wrong' }),
      })
    for (let i = 0; i < 25; i++) {
      const status = await exports.default.fetch('http://example.com/api/auth/status', { headers })
      expect(status.status).toBe(200)
    }

    for (let i = 0; i < 10; i++) expect((await wrong()).status).toBe(403)

    const limited = await wrong()
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(await limited.json()).toEqual({ error: 'too-many-requests' })

    const logout = await exports.default.fetch('http://example.com/api/auth/logout', { method: 'POST', headers })
    expect(logout.status).toBe(200)
  })

  it('normalizes spaces, hyphens, and lowercase in device codes', async () => {
    await env.DB.prepare('INSERT INTO credentials (id, public_key, counter, created_at) VALUES (?, ?, 0, ?)')
      .bind('cred-1', new Uint8Array([1, 2, 3]), new Date().toISOString())
      .run()
    const token = await createSession(env.DB)
    const codeRes = await exports.default.fetch('http://example.com/api/auth/device-code', {
      method: 'POST',
      headers: { cookie: `session=${token}` },
    })
    const { code } = (await codeRes.json()) as { code: string }
    const formatted = ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4, 8).toLowerCase()} ${code.slice(8).toLowerCase()} `

    const res = await exports.default.fetch('http://example.com/api/auth/register/options', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceCode: formatted }),
    })
    expect(res.status).toBe(200)
    const { challenge } = (await res.json()) as { challenge: string }
    const saved = await env.DB.prepare('SELECT device_code FROM challenges WHERE id = ?').bind(challenge).first()
    expect(saved).toEqual({ device_code: code })
  })
})

describe('validation limits and large imports', () => {
  it('enforces ciphertext format and field length caps', async () => {
    const cookie = await signedInCookie()
    expect((await call('POST', '/api/keys', cookie, { provider: 'OpenAI', type: 'secret', ciphertext: 'v1..a' })).status).toBe(400)
    expect((await call('POST', '/api/keys', cookie, { provider: 'OpenAI', type: 'secret', ciphertext: 'v1.AA=A.BB' })).status).toBe(400)
    expect((await call('POST', '/api/keys', cookie, { provider: 'a'.repeat(MAX_NAME + 1), type: 'secret', ciphertext: CIPHERTEXT })).status).toBe(400)
    expect((await call('POST', '/api/keys', cookie, { provider: 'OpenAI', type: 'secret', ciphertext: `v1.AAAA.${'A'.repeat(MAX_CIPHERTEXT)}` })).status).toBe(400)

    const validAccount = { name: 'Site', url: 'https://site.com', email: 'a@b.com', method: 'google' }
    expect((await call('POST', '/api/accounts', cookie, { ...validAccount, name: 'n'.repeat(MAX_NAME + 1) })).status).toBe(400)
    expect((await call('POST', '/api/accounts', cookie, { ...validAccount, url: 'u'.repeat(MAX_URL + 1) })).status).toBe(400)
    expect((await call('POST', '/api/accounts', cookie, { ...validAccount, email: `${'e'.repeat(MAX_EMAIL)}@x.com` })).status).toBe(400)

    expect((await call('PUT', '/api/vault', cookie, { salt: 'A'.repeat(MAX_SALT + 4), checkValue: CIPHERTEXT })).status).toBe(400)
    expect((await call('PUT', '/api/vault', cookie, { salt: 'c2FsdHNhbHQ=', checkValue: `v1.AAAA.${'A'.repeat(MAX_CHECK_VALUE)}` })).status).toBe(400)
  })

  it('chunks 600-row imports and rejects imports exceeding MAX_IMPORT_ROWS', async () => {
    const cookie = await signedInCookie()
    const rows600 = Array.from({ length: 600 }, (_, i) => ({
      name: `Site-${i}`,
      url: 'https://example.com',
      email: 'a@x.com',
      method: 'email',
    }))
    const first = await call('POST', '/api/accounts/import', cookie, rows600)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ created: 600, updated: 0 })

    const second = await call('POST', '/api/accounts/import', cookie, rows600.map((r) => ({ ...r, method: 'passkey' })))
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ created: 0, updated: 600 })

    const tooMany = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => ({
      name: `TooMany-${i}`,
      url: '',
      email: 'a@x.com',
      method: 'email',
    }))
    const rejected = await call('POST', '/api/accounts/import', cookie, tooMany)
    expect(rejected.status).toBe(400)
    expect(await rejected.json()).toEqual({ error: 'too-many-rows' })
  })

  it('rejects oversized JSON request bodies with 413 on auth and CRUD routes', async () => {
    const cookie = await signedInCookie()
    const oversized = JSON.stringify({ pad: 'x'.repeat(MAX_REQUEST_BYTES + 1) })

    const authRes = await exports.default.fetch('http://example.com/api/auth/register/options', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.60' },
      body: oversized,
    })
    expect(authRes.status).toBe(413)
    expect(await authRes.json()).toEqual({ error: 'too-large' })

    for (const path of ['/api/accounts', '/api/providers']) {
      const res = await exports.default.fetch(`http://example.com${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: oversized,
      })
      expect(res.status, path).toBe(413)
      expect(await res.json(), path).toEqual({ error: 'too-large' })
    }
  })
})
