import { env, exports } from 'cloudflare:workers'
import { it, expect, describe, beforeEach } from 'vitest'
import { createSession, hashToken } from '../../src/worker/session'
import { consumeDeviceCode } from '../../src/worker/owner'

const BASE = 'http://example.com'

function get(path: string, token?: string) {
  const headers: Record<string, string> = token ? { cookie: `session=${token}` } : {}
  return exports.default.fetch(`${BASE}${path}`, { headers })
}

function post(path: string, body: unknown = {}, token?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.cookie = `session=${token}`
  return exports.default.fetch(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
}

// Pretend an owner passkey already exists, so later registrations need a device code.
async function addFakeOwnerCredential() {
  await env.DB.prepare('INSERT INTO credentials (id, public_key, counter, created_at) VALUES (?, ?, 0, ?)')
    .bind('cred-1', new Uint8Array([1, 2, 3]), new Date().toISOString())
    .run()
}

async function newDeviceCode(token: string) {
  const res = await post('/api/auth/device-code', {}, token)
  return ((await res.json()) as { code: string }).code
}

beforeEach(async () => {
  for (const table of ['credentials', 'sessions', 'device_codes', 'challenges']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
})

describe('protected API', () => {
  it('GET /api/keys with no cookie is 401 unauthenticated', async () => {
    const res = await get('/api/keys')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthenticated' })
  })

  it('an expired session is 401 and its row is deleted', async () => {
    const token = 'expired-token'
    const past = new Date(Date.now() - 1000).toISOString()
    await env.DB.prepare('INSERT INTO sessions (id, expires_at) VALUES (?, ?)').bind(await hashToken(token), past).run()

    const res = await get('/api/keys', token)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthenticated' })
    expect(await env.DB.prepare('SELECT id FROM sessions').first()).toBeNull()
  })

  it('creating a session deletes expired sessions', async () => {
    const past = new Date(Date.now() - 1000).toISOString()
    await env.DB.prepare('INSERT INTO sessions (id, expires_at) VALUES (?, ?)').bind('old-hash', past).run()
    await createSession(env.DB)
    expect(await env.DB.prepare('SELECT id FROM sessions WHERE id = ?').bind('old-hash').first()).toBeNull()
  })

  it('a valid session gets past the auth check', async () => {
    const token = await createSession(env.DB)
    const res = await get('/api/keys', token)
    expect(res.status).toBe(200)
  })

  it('createSession stores only a hash of the token, valid for 30 days', async () => {
    const token = await createSession(env.DB, new Date('2026-11-01T00:00:00Z'))
    const row = await env.DB.prepare('SELECT id, expires_at FROM sessions').first<{ id: string; expires_at: string }>()
    expect(row?.id).toBe(await hashToken(token))
    expect(row?.id).not.toBe(token)
    expect(row?.expires_at).toBe('2026-12-01T00:00:00.000Z')
  })

  it('GET /api/health still works without a session', async () => {
    expect((await get('/api/health')).status).toBe(200)
  })
})

describe('GET /api/auth/status', () => {
  it('reports no owner and signed out', async () => {
    const res = await get('/api/auth/status')
    expect(await res.json()).toEqual({ ownerExists: false, signedIn: false })
  })

  it('reports owner and signed in', async () => {
    await addFakeOwnerCredential()
    const token = await createSession(env.DB)
    const res = await get('/api/auth/status', token)
    expect(await res.json()).toEqual({ ownerExists: true, signedIn: true })
  })
})

describe('POST /api/auth/register/options', () => {
  it('with no owner, refuses a wrong setup secret (403)', async () => {
    const res = await post('/api/auth/register/options', { setupSecret: 'nope' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'setup-secret' })
  })

  it('with no owner, returns options for the right setup secret', async () => {
    const res = await post('/api/auth/register/options', { setupSecret: env.SETUP_SECRET })
    expect(res.status).toBe(200)
    const options = (await res.json()) as { challenge: string; user: { name: string } }
    expect(options.user.name).toBe('owner')
    const row = await env.DB.prepare('SELECT kind FROM challenges WHERE id = ?').bind(options.challenge).first()
    expect(row).toEqual({ kind: 'register' })
  })

  it('with an owner, refuses the setup secret alone (403 device-code)', async () => {
    await addFakeOwnerCredential()
    const res = await post('/api/auth/register/options', { setupSecret: env.SETUP_SECRET })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'device-code' })
  })
})

describe('device codes', () => {
  it('POST /api/auth/device-code with no session is 401', async () => {
    const res = await post('/api/auth/device-code')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthenticated' })
  })

  it('a signed-in device gets an 12-character code valid for 10 minutes', async () => {
    const token = await createSession(env.DB)
    const before = Date.now()
    const code = await newDeviceCode(token)
    expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{12}$/)
    const row = await env.DB.prepare('SELECT expires_at FROM device_codes WHERE code = ?')
      .bind(code)
      .first<{ expires_at: string }>()
    const minutes = (Date.parse(row!.expires_at) - before) / 60000
    expect(minutes).toBeGreaterThan(9.9)
    expect(minutes).toBeLessThanOrEqual(10.01)
  })

  it('a valid code lets a new passkey start registering, and is recorded on the challenge', async () => {
    await addFakeOwnerCredential()
    const code = await newDeviceCode(await createSession(env.DB))

    const res = await post('/api/auth/register/options', { deviceCode: code })
    expect(res.status).toBe(200)
    const { challenge } = (await res.json()) as { challenge: string }
    const row = await env.DB.prepare('SELECT device_code FROM challenges WHERE id = ?').bind(challenge).first()
    expect(row).toEqual({ device_code: code })
    // Asking for options does not use up the code; only a verified passkey does.
    expect(await env.DB.prepare('SELECT code FROM device_codes').first()).toEqual({ code })
  })

  it('an expired code is refused', async () => {
    await addFakeOwnerCredential()
    const past = new Date(Date.now() - 1000).toISOString()
    await env.DB.prepare('INSERT INTO device_codes (code, expires_at) VALUES (?, ?)').bind('EXPIRED2', past).run()
    const res = await post('/api/auth/register/options', { deviceCode: 'EXPIRED2' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'device-code' })
  })

  it('a code used twice: the second use is refused', async () => {
    await addFakeOwnerCredential()
    const code = await newDeviceCode(await createSession(env.DB))

    // register/verify calls consumeDeviceCode once a passkey checks out.
    // We call it directly because a real passkey needs a browser.
    expect(await consumeDeviceCode(env.DB, code)).toBe(true)
    expect(await consumeDeviceCode(env.DB, code)).toBe(false)

    const res = await post('/api/auth/register/options', { deviceCode: code })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'device-code' })
  })
})

describe('POST /api/auth/logout', () => {
  it('deletes the session row and clears the cookie', async () => {
    const token = await createSession(env.DB)
    const res = await post('/api/auth/logout', {}, token)
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toBe('session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0')
    expect(await env.DB.prepare('SELECT id FROM sessions').first()).toBeNull()
    expect((await get('/api/keys', token)).status).toBe(401)
  })
})

describe('verify routes reject bad input with 400', () => {
  it('register/verify with a challenge we never issued', async () => {
    const clientDataJSON = btoa(JSON.stringify({ challenge: 'never-issued' })).replace(/=+$/, '')
    const body = { id: 'x', rawId: 'x', type: 'public-key', response: { clientDataJSON } }
    const res = await post('/api/auth/register/verify', body)
    expect(res.status).toBe(400)
  })

  it('login/verify with garbage', async () => {
    const res = await post('/api/auth/login/verify', { nonsense: true })
    expect(res.status).toBe(400)
  })
})
