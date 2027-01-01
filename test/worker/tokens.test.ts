import { env, exports } from 'cloudflare:workers'
import { it, expect, describe, beforeEach } from 'vitest'
import { authFailures } from '../../src/worker/rateLimit'
import { call, signedInCookie, CIPHERTEXT } from './helpers'

let cookie: string

beforeEach(async () => {
  for (const table of ['access_tokens', 'credentials_v2', 'providers', 'sessions']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
  authFailures.reset('unknown:token')
  cookie = await signedInCookie()
})

// Call the worker with a bearer token (and no session).
function withToken(method: string, path: string, token: string, body?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  return exports.default.fetch(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}

async function makeToken(label = 'Claude') {
  const res = await call('POST', '/api/access-tokens', cookie, { label })
  return (await res.json()) as { id: string; token: string }
}

describe('creating and listing', () => {
  it('creates an atk_ token shown once with 90-day default expiry, and lists it without token or hash', async () => {
    const before = Date.now()
    const res = await call('POST', '/api/access-tokens', cookie, { label: '  Claude  ' })
    expect(res.status).toBe(200)
    const made = (await res.json()) as { id: string; token: string; expiresAt: string | null }
    expect(made.token).toMatch(/^atk_[A-Za-z0-9_-]{43}$/)
    expect(made.expiresAt).toBeTruthy()
    const days = (Date.parse(made.expiresAt!) - before) / (24 * 60 * 60 * 1000)
    expect(days).toBeGreaterThan(89.9)
    expect(days).toBeLessThanOrEqual(90.01)

    const list = await call('GET', '/api/access-tokens', cookie)
    const text = await list.text()
    expect(text).not.toContain(made.token)
    expect(text).not.toContain('token_hash')
    const rows = JSON.parse(text) as Record<string, unknown>[]
    expect(rows).toEqual([{
      id: made.id,
      label: 'Claude',
      createdAt: expect.any(String),
      lastUsedAt: null,
      revokedAt: null,
      expiresAt: made.expiresAt,
    }])
    const stored = await env.DB.prepare('SELECT token_hash FROM access_tokens').first<{ token_hash: string }>()
    expect(text).not.toContain(stored!.token_hash)
  })

  it('supports custom expiresInDays and explicit null (never expires), and rejects invalid values', async () => {
    const before = Date.now()
    const custom = await (await call('POST', '/api/access-tokens', cookie, { label: 'Short', expiresInDays: 30 })).json() as { expiresAt: string }
    const days = (Date.parse(custom.expiresAt) - before) / (24 * 60 * 60 * 1000)
    expect(days).toBeGreaterThan(29.9)
    expect(days).toBeLessThanOrEqual(30.01)

    const never = await (await call('POST', '/api/access-tokens', cookie, { label: 'Never', expiresInDays: null })).json() as { expiresAt: string | null }
    expect(never.expiresAt).toBeNull()

    for (const expiresInDays of [0, -5, 366, 1.5, '30', true]) {
      expect((await call('POST', '/api/access-tokens', cookie, { label: 'Bad', expiresInDays })).status, String(expiresInDays)).toBe(400)
    }
  })

  it('rejects empty, blank, non-string and too-long labels', async () => {
    for (const label of ['', '   ', 5, 'x'.repeat(201)]) {
      expect((await call('POST', '/api/access-tokens', cookie, { label })).status).toBe(400)
    }
  })

  it('management routes need a session', async () => {
    for (const [method, path] of [['POST', '/api/access-tokens'], ['GET', '/api/access-tokens'], ['DELETE', '/api/access-tokens/x']]) {
      expect((await call(method, path)).status, `${method} ${path}`).toBe(401)
    }
  })
})

describe('reading with a token', () => {
  it('can read vault, providers, credentials and accounts', async () => {
    const { token } = await makeToken()
    for (const path of ['/api/vault', '/api/providers', '/api/credentials', '/api/accounts']) {
      expect((await withToken('GET', path, token)).status, path).toBe(200)
    }
  })

  it('records last_used_at', async () => {
    const { id, token } = await makeToken()
    await withToken('GET', '/api/providers', token)
    const rows = (await (await call('GET', '/api/access-tokens', cookie)).json()) as { id: string; lastUsedAt: string | null }[]
    expect(rows.find((r) => r.id === id)!.lastUsedAt).toBeTruthy()
  })

  it('gets exactly 401 on every forbidden route or method', async () => {
    const { token } = await makeToken()
    const attempts: [string, string, unknown?][] = [
      ['HEAD', '/api/vault'], ['GET', '/api/vault/'], ['GET', '/api/vault%2Fx'], ['GET', '/api/vault/extra'],
      ['GET', '/api/providers/x'], ['POST', '/api/vault', {}], ['POST', '/api/credentials', {}],
      ['PUT', '/api/credentials/x', {}], ['POST', '/api/providers', { name: 'X', meta: CIPHERTEXT }],
      ['DELETE', '/api/providers/x'], ['POST', '/api/access-tokens', { label: 'evil' }], ['GET', '/api/access-tokens'],
      ['DELETE', '/api/access-tokens/x'], ['POST', '/api/auth/device-code', {}], ['GET', '/api/keys'],
    ]
    for (const [method, path, body] of attempts) {
      authFailures.reset('unknown:token') // so the limiter never hides the real answer
      expect((await withToken(method, path, token, body)).status, `${method} ${path}`).toBe(401)
    }
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM access_tokens').first('n')).toBe(1)
  })

  it('a query string does not change the path: GET /api/vault?x=1 is 200', async () => {
    const { token } = await makeToken()
    expect((await withToken('GET', '/api/vault?x=1', token)).status).toBe(200)
  })

  it('about 11 forbidden bearer attempts from one client lead to 429 (deliberate lockout)', async () => {
    const { token } = await makeToken()
    for (let i = 0; i < 10; i++) expect((await withToken('POST', '/api/vault', token, {})).status).toBe(401)
    expect((await withToken('POST', '/api/vault', token, {})).status).toBe(429)
  })

  it('401 for a random atk_ string, a non-bearer scheme and no header', async () => {
    expect((await withToken('GET', '/api/providers', 'atk_' + 'A'.repeat(43))).status).toBe(401)
    const basic = await exports.default.fetch('http://example.com/api/providers', { headers: { authorization: 'Basic abc' } })
    expect(basic.status).toBe(401)
    expect((await call('GET', '/api/providers')).status).toBe(401)
  })

  it('rejects expired tokens with token-expired without updating last_used_at or locking out replacement', async () => {
    const { id: expId, token: expToken } = await makeToken('Expired')
    await env.DB.prepare('UPDATE access_tokens SET expires_at = ? WHERE id = ?')
      .bind(new Date(Date.now() - 1000).toISOString(), expId)
      .run()

    for (let i = 0; i < 12; i++) {
      const res = await withToken('GET', '/api/providers', expToken)
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'token-expired' })
    }
    const expRow = await env.DB.prepare('SELECT last_used_at FROM access_tokens WHERE id = ?').bind(expId).first<{ last_used_at: string | null }>()
    expect(expRow!.last_used_at).toBeNull()
    expect(authFailures.size()).toBe(0)

    const { token: legacyToken } = await (await call('POST', '/api/access-tokens', cookie, { label: 'Legacy', expiresInDays: null })).json() as { token: string }
    expect((await withToken('GET', '/api/providers', legacyToken)).status).toBe(200)
  })

  it('401 after revoke, and revoke is idempotent; unknown id is 404', async () => {
    const { id, token } = await makeToken()
    expect((await call('DELETE', `/api/access-tokens/${id}`, cookie)).status).toBe(200)
    const first = (await (await call('GET', '/api/access-tokens', cookie)).json()) as { revokedAt: string }[]
    expect(first[0].revokedAt).toBeTruthy()
    expect((await call('DELETE', `/api/access-tokens/${id}`, cookie)).status).toBe(200)
    const second = (await (await call('GET', '/api/access-tokens', cookie)).json()) as { revokedAt: string }[]
    expect(second[0].revokedAt).toBe(first[0].revokedAt)
    expect((await withToken('GET', '/api/providers', token)).status).toBe(401)
    expect((await call('DELETE', '/api/access-tokens/nope', cookie)).status).toBe(404)
  })

  it('counts bad bearer attempts and blocks with 429, but a good token is not counted', async () => {
    const { token } = await makeToken()
    for (let i = 0; i < 30; i++) expect((await withToken('GET', '/api/providers', token)).status).toBe(200)
    for (let i = 0; i < 10; i++) expect((await withToken('GET', '/api/providers', 'atk_bad')).status).toBe(401)
    expect((await withToken('GET', '/api/providers', 'atk_bad')).status).toBe(429)
    expect((await withToken('GET', '/api/providers', token)).status).toBe(429)
  })

  it('30 parallel calls with a valid token all succeed', async () => {
    const { token } = await makeToken()
    const results = await Promise.all(Array.from({ length: 30 }, () => withToken('GET', '/api/providers', token)))
    expect(results.map((r) => r.status)).toEqual(Array(30).fill(200))
    expect(authFailures.size()).toBe(0)
  })

  it('requests without an Authorization header are not counted', async () => {
    for (let i = 0; i < 20; i++) await call('GET', '/api/providers')
    expect(authFailures.size()).toBe(0)
  })

  it('a signed-in session still works for everything', async () => {
    expect((await call('GET', '/api/providers', cookie)).status).toBe(200)
  })
})
