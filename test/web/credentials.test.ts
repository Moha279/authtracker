import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import type { CredentialData } from '../../src/shared/types'
import {
  TooLargeError, attention, detect, envLines, envValue, isEnvName, isPublic, last4, openCredential, openMeta, sealCredential, sealMeta,
} from '../../src/web/credentials'
import { TEMPLATES } from '../../src/web/templates'
import { createVault } from '../../src/web/vault'

const make = (o: Partial<CredentialData> = {}): CredentialData => ({
  label: 'Secret key', kind: 'secret', env: 'live', value: 'sk_live_x', envName: '', usedIn: '', notes: '',
  expires: '', rotated: '', previous: null, ...o,
})
const today = new Date('2026-11-25T15:00:00Z')
const plus = (n: number) => new Date(Date.UTC(2026, 10, 25 + n)).toISOString().slice(0, 10)

describe('seal and open', () => {
  it('round-trips a 10 KB PEM value', async () => {
    const { key } = await createVault('pw')
    const pem = '-----BEGIN PRIVATE KEY-----\n' + 'A'.repeat(10_000) + '\n-----END PRIVATE KEY-----'
    const back = await openCredential(key, await sealCredential(key, make({ kind: 'privateKey', value: pem })))
    expect(back.value).toBe(pem)
  })
  it('rejects a value over 16_384 characters', async () => {
    const { key } = await createVault('pw')
    await expect(sealCredential(key, make({ value: 'x'.repeat(16_385) }))).rejects.toBeInstanceOf(TooLargeError)
    await sealCredential(key, make({ value: 'x'.repeat(16_384) }))
  })
  it('fills missing fields with defaults', async () => {
    const { key } = await createVault('pw')
    const { encryptKey } = await import('../../src/web/vault')
    const ct = await encryptKey(key, JSON.stringify({ label: 'Old', value: 'v' }))
    const d = await openCredential(key, ct)
    expect(d).toMatchObject({ label: 'Old', value: 'v', kind: 'other', env: 'none', envName: '', previous: null })
  })
  it('round-trips provider meta', async () => {
    const { key } = await createVault('pw')
    const meta = { template: 'Stripe', loginId: '3', org: 'Acme', dashboardUrl: 'https://x.test', notes: 'n' }
    expect(await openMeta(key, await sealMeta(key, meta))).toEqual(meta)
    expect(await openMeta(key, await sealMeta(key, { template: 'Custom' } as never))).toMatchObject({ loginId: null, org: '' })
  })
})

describe('detect', () => {
  it('knows verified prefixes', () => {
    expect(detect('sk_live_abc')).toEqual({ kind: 'secret', env: 'live', provider: 'Stripe', confident: true })
    expect(detect('pk_test_x')).toMatchObject({ kind: 'publishable', env: 'test', confident: true })
    expect(detect('AKIAIOSFODNN7EXAMPLE')).toMatchObject({ kind: 'accessKeyId', provider: 'AWS', confident: true })
    expect(detect('postgres://u:p@h/db')).toMatchObject({ kind: 'connection', provider: null })
    expect(detect('-----BEGIN PRIVATE KEY-----')).toMatchObject({ kind: 'privateKey' })
  })
  it('marks unverified prefixes as not confident', () => {
    expect(detect('whsec_x')?.confident).toBe(false)
    expect(detect('ghp_x')?.confident).toBe(false)
    expect(detect('re_x')?.confident).toBe(false)
  })
  it('returns null for unknown text', () => {
    expect(detect('hello')).toBeNull()
  })
})

describe('last4 and isPublic', () => {
  it('shows at most the last 4 characters', () => {
    expect(last4('abc')).toBe('abc')
    expect(last4('abcdefg')).toBe('defg')
    expect(isPublic('publishable')).toBe(true)
    expect(isPublic('secret')).toBe(false)
  })
})

describe('attention', () => {
  const item = (data: CredentialData) => ({ provider: 'Stripe', providerId: 'p1', id: 'c1', data })
  it('reports expiring, expired and old-key items', () => {
    expect(attention([item(make({ expires: plus(13) }))], today)[0].text).toBe('expires in 13d')
    expect(attention([item(make({ expires: plus(-4) }))], today)[0].text).toBe('expired 4d ago')
    expect(attention([item(make({ expires: plus(31) }))], today)).toEqual([])
    expect(attention([item(make({ expires: plus(30) }))], today)).toHaveLength(1)
    const prev = { value: 'old', replacedOn: plus(-1), deleteBy: '2026-11-27' }
    expect(attention([item(make({ previous: prev }))], today)[0].text).toBe('delete old key by 2026-11-27')
  })
  it('carries ids and ignores items with nothing to report', () => {
    const r = attention([item(make({ expires: plus(1) })), item(make())], today)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ providerId: 'p1', credentialId: 'c1' })
  })
})

describe('envLines', () => {
  const one = (value: string, envName = 'A') => envLines([make({ envName, value })])
  it('leaves plain values unquoted', () => {
    expect(one('plain')).toBe('A=plain')
  })
  it('single-quotes values that need quoting, verbatim', () => {
    expect(one('say "hi"')).toBe('A=\'say "hi"\'')
    expect(one('C:\\dir x')).toBe('A=\'C:\\dir x\'')
    expect(one('$HOME/x')).toBe('A=\'$HOME/x\'')
    expect(one('a=b')).toBe('A=\'a=b\'')
  })
  it('single-quotes multi-line values verbatim (PEM, pretty-printed service-account JSON)', () => {
    const pem = '-----BEGIN KEY-----\nabc\n-----END KEY-----'
    expect(one(pem)).toBe(`A='${pem}'`)
    const json = '{\n  "type": "service_account",\n  "private_key": "-----BEGIN KEY-----\\nabc\\n-----END KEY-----\\n"\n}'
    expect(one(json)).toBe(`A='${json}'`)
  })
  it('double-quotes (newlines as \\n) only when the value contains an apostrophe, escaping \\ and "', () => {
    expect(one("it's")).toBe('A="it\'s"')
    expect(one("it's\nx")).toBe('A="it\'s\\nx"')
    expect(one('a\'b"c\\d\ne')).toBe('A="a\'b\\"c\\\\d\\ne"')
    expect(one('a`b')).toBe("A='a`b'")
  })
  it('skips items with no or invalid envName', () => {
    const out = envLines([
      make({ envName: 'OK', value: 'v' }),
      make({ envName: '', value: 'x' }),
      make({ envName: 'BAD\nNAME', value: 'x' }),
      make({ envName: 'A=B', value: 'x' }),
      make({ envName: 'A B', value: 'x' }),
      make({ envName: '1ABC', value: 'x' }),
      make({ envName: ' PADDED ', value: 'y' }),
    ])
    expect(out).toBe('OK=v\nPADDED=y')
  })
})

describe('envValue and isEnvName', () => {
  it('formats one value exactly like envLines does', () => {
    for (const v of ['plain', 'a b', "it's", 'x\ny', '$HOME']) expect(`A=${envValue(v)}`).toBe(envLines([make({ envName: 'A', value: v })]))
  })
  it('accepts only names dotenv can read', () => {
    expect(isEnvName('STRIPE_SECRET_KEY')).toBe(true)
    expect(isEnvName('_x1')).toBe(true)
    for (const bad of ['', '1A', 'A B', 'A=B', 'A\nB']) expect(isEnvName(bad)).toBe(false)
  })
})

describe('defensive parsing', () => {
  const raw = async (json: string) => {
    const { key } = await createVault('pw')
    const { encryptKey } = await import('../../src/web/vault')
    return { key, ct: await encryptKey(key, json) }
  }
  it('coerces wrong field types', async () => {
    const { key, ct } = await raw(JSON.stringify({ value: null, expires: 5, kind: 'bogus', env: 7, previous: {} }))
    expect(await openCredential(key, ct)).toMatchObject({ value: '', expires: '', kind: 'other', env: 'none', previous: null })
  })
  it('keeps a well-formed previous key', async () => {
    const previous = { value: 'o', replacedOn: '2026-01-01', deleteBy: '2026-01-08' }
    const { key, ct } = await raw(JSON.stringify({ previous }))
    expect((await openCredential(key, ct)).previous).toEqual(previous)
  })
  it('throws on non-objects', async () => {
    for (const json of ['"abc"', '[]', 'null', '5', 'not json']) {
      const { key, ct } = await raw(json)
      await expect(openCredential(key, ct)).rejects.toThrow('Unreadable credential')
      await expect(openMeta(key, ct)).rejects.toThrow('Unreadable credential')
    }
  })
  it('coerces meta fields', async () => {
    const { key, ct } = await raw(JSON.stringify({ org: 3, loginId: 4 }))
    expect(await openMeta(key, ct)).toEqual({ template: 'Custom', loginId: null, org: '', dashboardUrl: '', notes: '' })
  })
  it('attention skips bad dates and handles empty labels', () => {
    const item = (data: CredentialData) => ({ provider: 'Stripe', providerId: 'p', id: 'c', data })
    expect(attention([item(make({ expires: 'soon' })), item(make({ expires: '2026-02-31' }))], today)).toEqual([])
    expect(attention([item(make({ label: '', expires: plus(2) }))], today)[0].label).toBe('Stripe')
  })
})
describe('templates', () => {
  it('has the ten preview entries', () => {
    expect(Object.keys(TEMPLATES)).toEqual([
      'Stripe', 'OpenAI', 'Anthropic', 'AWS', 'GitHub', 'Google OAuth', 'Supabase', 'Cloudflare', 'Clerk', 'Custom',
    ])
    expect(TEMPLATES.Stripe.dashboardUrl).toBe('https://dashboard.stripe.com/apikeys')
  })
})
