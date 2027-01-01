import { describe, expect, it } from 'vitest'
import type { CredentialData } from '../../src/shared/types'
import { sealCredential, sealMeta } from '../../src/web/credentials'
import { createVault } from '../../src/web/vault'
import { AuthError, fetchSnapshot, openSnapshot } from '../../mcp/src/client'

const TOKEN = 'atk_testtoken'

function fakeFetch(status = 200, bodies: Record<string, unknown> = {}) {
  const calls: { url: string; init: RequestInit }[] = []
  const fn = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    const path = new URL(String(url)).pathname
    return new Response(JSON.stringify(bodies[path] ?? []), { status })
  }
  return { fn: fn as typeof fetch, calls }
}

describe('fetchSnapshot', () => {
  it('reads the three lists with the access code and never follows redirects', async () => {
    const f = fakeFetch(200, { '/api/providers': [{ id: 'p1' }] })
    const snap = await fetchSnapshot({ url: 'https://my-pc.local:8787/', token: TOKEN }, f.fn)
    expect(snap.providers).toEqual([{ id: 'p1' }])
    expect(f.calls.map((c) => c.url).sort()).toEqual([
      'https://my-pc.local:8787/api/accounts',
      'https://my-pc.local:8787/api/credentials',
      'https://my-pc.local:8787/api/providers',
    ])
    for (const c of f.calls) {
      expect(new Headers(c.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
      expect(c.init.redirect).toBe('error')
    }
  })

  it('turns a 401 into a readable message without the access code', async () => {
    const err = await fetchSnapshot({ url: 'http://localhost:8787', token: TOKEN }, fakeFetch(401).fn).catch((e) => e)
    expect(err).toBeInstanceOf(AuthError)
    expect(err.message).toBe('Access code is wrong, expired, or revoked — create a new one in Settings → Connect AI tool, then run npm run mcp:setup')
    expect(err.message).not.toContain(TOKEN)
  })

  it('refuses plain http to anything but this computer', async () => {
    await expect(fetchSnapshot({ url: 'http://tracker.example.com', token: TOKEN }, fakeFetch().fn)).rejects.toThrow(/https/)
  })

  it('turns a 401 token-expired and 429 into clear messages without the access code', async () => {
    const expiredFn = (async () => new Response(JSON.stringify({ error: 'token-expired' }), { status: 401 })) as typeof fetch
    const expiredErr = await fetchSnapshot({ url: 'http://localhost:8787', token: TOKEN }, expiredFn).catch((e) => e)
    expect(expiredErr).toBeInstanceOf(AuthError)
    expect(expiredErr.message).toContain('has expired')
    expect(expiredErr.message).not.toContain(TOKEN)

    const limitedFn = (async () => new Response(JSON.stringify({ error: 'too-many-requests' }), { status: 429, headers: { 'retry-after': '42' } })) as typeof fetch
    await expect(fetchSnapshot({ url: 'http://localhost:8787', token: TOKEN }, limitedFn)).rejects.toThrow(/429.*42s/)
  })

  it('reports untrusted TLS certificate errors with NODE_EXTRA_CA_CERTS guidance', async () => {
    const tlsFail = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } })
    }) as typeof fetch
    const err = await fetchSnapshot({ url: 'https://my-pc.local:8787', token: TOKEN }, tlsFail).catch((e) => e)
    expect(err.message).toContain('NODE_EXTRA_CA_CERTS')
    expect(err.message).not.toContain('Is it running?')
  })

  it('reports other server errors by status', async () => {
    await expect(fetchSnapshot({ url: 'http://127.0.0.1:3000', token: TOKEN }, fakeFetch(500).fn)).rejects.toThrow(/500/)
  })
})

describe('openSnapshot', () => {
  it('decrypts providers and credentials and counts unreadable ones', async () => {
    const { key } = await createVault('pw')
    const other = (await createVault('pw2')).key
    const data: CredentialData = {
      label: 'Secret key', kind: 'secret', env: 'test', value: 'sk_test_x', envName: '', usedIn: '', notes: '', expires: '', rotated: '', previous: null,
    }
    const meta = { template: 'Stripe', loginId: null, org: 'Acme', dashboardUrl: '', notes: '' }
    const snap = await openSnapshot(key, {
      providers: [{ id: 'p1', name: 'Stripe', meta: await sealMeta(key, meta), createdAt: '', updatedAt: '' }],
      credentials: [
        { id: 'c1', providerId: 'p1', data: await sealCredential(key, data), createdAt: '', updatedAt: '' },
        { id: 'c2', providerId: 'p1', data: await sealCredential(other, data), createdAt: '', updatedAt: '' },
      ],
      accounts: [],
    })
    expect(snap.providers).toEqual([{ id: 'p1', name: 'Stripe', meta }])
    expect(snap.credentials).toEqual([{ id: 'c1', providerId: 'p1', data }])
    expect(snap.unreadable).toBe(1)
  })
})
