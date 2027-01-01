import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { normalizeIp } from '../../src/worker/clientKey'
import { createFailureLimiter } from '../../src/worker/rateLimit'

beforeEach(async () => {
  for (const table of ['credentials', 'sessions', 'device_codes', 'challenges']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run()
  }
})

// Send a request as a given client (CF-Connecting-IP is what Cloudflare sets on the real internet).
function post(path: string, client: string, body: unknown = {}) {
  return exports.default.fetch(`http://example.com${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': client },
    body: JSON.stringify(body),
  })
}

async function addOwner() {
  await env.DB.prepare('INSERT INTO credentials (id, public_key, counter, created_at) VALUES (?, ?, 0, ?)')
    .bind('cred-1', new Uint8Array([1, 2, 3]), new Date().toISOString())
    .run()
}

const wrongSecret = (client: string) => post('/api/auth/register/options', client, { setupSecret: 'wrong' })

describe('createFailureLimiter', () => {
  it('blocks after max failures and reports seconds to wait', () => {
    const limiter = createFailureLimiter(3, 60_000)
    for (let i = 0; i < 3; i++) {
      expect(limiter.blocked('a', 1000)).toBe(0)
      limiter.fail('a', 1000)
    }
    expect(limiter.blocked('a', 1000)).toBe(60)
    expect(limiter.blocked('a', 31_000)).toBe(30)
    expect(limiter.blocked('b', 1000)).toBe(0)
  })

  it('forgets failures after the window and on reset', () => {
    const limiter = createFailureLimiter(2, 60_000)
    limiter.fail('a', 0)
    limiter.fail('a', 0)
    expect(limiter.blocked('a', 59_000)).toBeGreaterThan(0)
    expect(limiter.blocked('a', 60_001)).toBe(0)
    limiter.fail('c', 0)
    limiter.fail('c', 0)
    limiter.reset('c')
    expect(limiter.blocked('c', 0)).toBe(0)
  })
})

describe('limiter bounds', () => {
  it('keeps at most maxKeys keys, dropping the oldest', () => {
    const limiter = createFailureLimiter(10, 60_000, 5000)
    for (let i = 0; i < 20_000; i++) limiter.fail(`client-${i}`, 1000)
    expect(limiter.size()).toBeLessThanOrEqual(5000)
    expect(limiter.blocked('client-19999', 1000)).toBe(0) // newest kept, counted once
  })

  it('refund takes one failure back', () => {
    const limiter = createFailureLimiter(1, 60_000)
    limiter.fail('a', 0)
    expect(limiter.blocked('a', 0)).toBeGreaterThan(0)
    limiter.refund('a')
    expect(limiter.blocked('a', 0)).toBe(0)
  })

  it('refreshes LRU order on repeat failures so active blocked clients are not evicted early', () => {
    const limiter = createFailureLimiter(2, 60_000, 3)
    limiter.fail('a', 1000)
    limiter.fail('b', 1000)
    limiter.fail('c', 1000)
    limiter.fail('a', 1000) // blocks 'a' and refreshes it past 'b' and 'c'
    expect(limiter.blocked('a', 1000)).toBeGreaterThan(0)
    limiter.fail('d', 1000) // full -> evicts 'b', not 'a'
    expect(limiter.blocked('a', 1000)).toBeGreaterThan(0)
  })
})

describe('client keys', () => {
  it('leaves IPv4 alone and reduces IPv6 to its /64', () => {
    expect(normalizeIp('203.0.113.9')).toBe('203.0.113.9')
    expect(normalizeIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64')
    expect(normalizeIp('2001:DB8:1:2::5')).toBe('2001:db8:1:2::/64')
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(normalizeIp('::ffff:203.0.113.9')).toBe('203.0.113.9')
  })

  it('counts two addresses in the same IPv6 /64 as one client', async () => {
    for (let i = 0; i < 10; i++) await wrongSecret(`2001:db8:5:6::${i + 1}`)
    expect((await wrongSecret('2001:db8:5:6:ffff::1')).status).toBe(429)
    expect((await wrongSecret('2001:db8:5:7::1')).status).toBe(403)
  })
})

describe('per-client rate limit on failed sign-in attempts', () => {
  it('blocks a client after 10 failures for that endpoint', async () => {
    for (let i = 0; i < 10; i++) expect((await wrongSecret('10.0.0.1')).status).toBe(403)
    const limited = await wrongSecret('10.0.0.1')
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(await limited.json()).toEqual({ error: 'too-many-requests' })
  })

  it('another client is not blocked', async () => {
    for (let i = 0; i < 11; i++) await wrongSecret('10.0.0.2')
    expect((await wrongSecret('10.0.0.3')).status).toBe(403)
  })

  it('the same client on another endpoint is not blocked', async () => {
    for (let i = 0; i < 11; i++) await wrongSecret('10.0.0.4')
    expect((await post('/api/auth/register/options', '10.0.0.4', { setupSecret: 'wrong' })).status).toBe(429)
    // Sign-in has its own counter.
    await addOwner()
    expect((await post('/api/auth/login/options', '10.0.0.4')).status).toBe(200)
  })

  it('successful requests are never counted', async () => {
    await addOwner()
    for (let i = 0; i < 21; i++) expect((await post('/api/auth/login/options', '10.0.0.5')).status).toBe(200)
  })

  it('caps login/options challenge writes per client without blocking another client', async () => {
    await addOwner()
    for (let i = 0; i < 30; i++) expect((await post('/api/auth/login/options', '10.0.2.1')).status).toBe(200)
    const limited = await post('/api/auth/login/options', '10.0.2.1')
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(await limited.json()).toEqual({ error: 'too-many-requests' })
    expect((await post('/api/auth/login/options', '10.0.2.2')).status).toBe(200)
  })

  it('wrong setup secret 11 times from client A blocks A, client B with the right secret still gets 200', async () => {
    for (let i = 0; i < 11; i++) await wrongSecret('10.0.0.6')
    expect((await wrongSecret('10.0.0.6')).status).toBe(429)
    const ok = await post('/api/auth/register/options', '10.0.0.7', { setupSecret: env.SETUP_SECRET })
    expect(ok.status).toBe(200)
  })

  it('a failed passkey verification counts as a failure', async () => {
    for (let i = 0; i < 10; i++) expect((await post('/api/auth/login/verify', '10.0.0.8', {})).status).toBe(400)
    expect((await post('/api/auth/login/verify', '10.0.0.8', {})).status).toBe(429)
  })

  it('ignores x-authtracker-client on Workers (only CF-Connecting-IP is trusted)', async () => {
    for (let i = 0; i < 11; i++) {
      await exports.default.fetch('http://example.com/api/auth/register/options', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.9', 'x-authtracker-client': `fake-${i}` },
        body: JSON.stringify({ setupSecret: 'wrong' }),
      })
    }
    expect((await wrongSecret('10.0.0.9')).status).toBe(429)
  })

  it('parallel wrong guesses from one client cannot all slip through', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => wrongSecret('10.0.1.1')))
    const statuses = results.map((r) => r.status)
    expect(statuses.filter((x) => x === 429).length).toBeGreaterThan(0)
    expect(statuses.filter((x) => x !== 429).length).toBeLessThanOrEqual(10)
  })

  it('guesses from many clients never block a correct setup secret from another client', async () => {
    for (let i = 0; i < 101; i++) expect((await wrongSecret(`198.51.100.${i}`)).status).toBe(403)
    expect((await post('/api/auth/register/options', '198.51.101.2', { setupSecret: env.SETUP_SECRET })).status).toBe(200)
  })
})
