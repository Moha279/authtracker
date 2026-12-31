import { describe, expect, it } from 'vitest'
import type { CredentialData, ProviderMeta } from '../../src/shared/types'
import { ApiError } from '../../src/web/api'
import { kindChoices } from '../../src/web/keysData'
import { deleteProviderText, missingSlots, pageEnvs, replaceValue, saveProblem, searchProviders, type OpenProvider } from '../../src/web/screens/keysTab'

const cred = (o: Partial<CredentialData>): CredentialData => ({
  label: '', kind: 'secret', env: 'none', value: 'v', envName: '', usedIn: '', notes: '',
  expires: '', rotated: '', previous: null, ...o,
})

const meta = (template = 'Custom'): ProviderMeta => ({ template, loginId: null, org: '', dashboardUrl: '', notes: '' })

function provider(id: string, name: string, creds: CredentialData[], template = 'Custom'): OpenProvider {
  const t = '2026-11-25T00:00:00.000Z'
  return {
    row: { id, name, meta: 'v1.x', createdAt: t, updatedAt: t },
    meta: meta(template),
    creds: creds.map((data, i) => ({ row: { id: `${id}-${i}`, providerId: id, data: 'v1.x', createdAt: t, updatedAt: t }, data })),
  }
}

const providers = [
  provider('p1', 'Stripe', [cred({ label: 'Secret key', envName: 'STRIPE_SECRET_KEY', usedIn: 'shop-api · Cloudflare secret' })], 'Stripe'),
  provider('p2', 'OpenAI', [cred({ label: 'Project key (invoice-bot)', envName: 'OPENAI_API_KEY' })], 'OpenAI'),
]

describe('searchProviders', () => {
  it('returns everything for an empty search', () => {
    expect(searchProviders(providers, '  ')).toHaveLength(2)
  })

  it('finds a provider by its name, ignoring case', () => {
    expect(searchProviders(providers, 'sTRIPE').map((p) => p.row.name)).toEqual(['Stripe'])
  })

  it('finds Stripe by the .env name of one of its keys', () => {
    expect(searchProviders(providers, 'STRIPE_SECRET_KEY').map((p) => p.row.name)).toEqual(['Stripe'])
  })

  it('finds Stripe by where a key is used', () => {
    expect(searchProviders(providers, 'shop-api').map((p) => p.row.name)).toEqual(['Stripe'])
  })

  it('finds a provider by a key label, case-insensitive', () => {
    expect(searchProviders(providers, 'INVOICE-BOT').map((p) => p.row.name)).toEqual(['OpenAI'])
  })

  it('never matches on the secret value', () => {
    const p = [provider('p3', 'Acme', [cred({ value: 'sk_live_supersecret' })])]
    expect(searchProviders(p, 'supersecret')).toEqual([])
  })
})

describe('missingSlots', () => {
  it('lists template slots that have no key yet in that environment', () => {
    const p = provider('p1', 'Stripe', [cred({ kind: 'secret', env: 'test' })], 'Stripe')
    expect(missingSlots(p, 'test')).toEqual(['publishable', 'webhook'])
    expect(missingSlots(p, 'live')).toEqual(['publishable', 'secret', 'webhook'])
  })

  it('gives nothing for environments the template does not use, or for Custom', () => {
    expect(missingSlots(provider('p1', 'Stripe', [], 'Stripe'), 'prod')).toEqual([])
    expect(missingSlots(provider('p9', 'Acme', []), 'none')).toEqual([])
  })
})

describe('pageEnvs', () => {
  it('shows the template environments plus any used ones, in a fixed order', () => {
    const p = provider('p1', 'Stripe', [cred({ env: 'dev' })], 'Stripe')
    expect(pageEnvs(p)).toEqual(['live', 'test', 'dev'])
  })

  it('shows only used environments for a Custom provider', () => {
    expect(pageEnvs(provider('p9', 'Acme', []))).toEqual([])
    expect(pageEnvs(provider('p9', 'Acme', [cred({ env: 'none' })]))).toEqual(['none'])
  })
})

describe('replaceValue', () => {
  it('keeps the old value as previous for 7 days and records the date', () => {
    const before = cred({ value: 'sk_old_1234', label: 'Secret key' })
    const after = replaceValue(before, '  sk_new_5678 ', new Date('2026-11-25T15:00:00Z'))
    expect(after.value).toBe('sk_new_5678')
    expect(after.rotated).toBe('2026-11-25')
    expect(after.previous).toEqual({ value: 'sk_old_1234', replacedOn: '2026-11-25', deleteBy: '2026-12-02' })
    expect(after.label).toBe('Secret key')
    expect(before.value).toBe('sk_old_1234') // the input is not changed
  })
})

describe('saveProblem', () => {
  it('tells a stale save (409) from a deleted item (404), and ignores other errors', () => {
    expect(saveProblem(new ApiError(409, 'stale'))).toBe('stale')
    expect(saveProblem(new ApiError(404, 'not-found'))).toBe('gone')
    expect(saveProblem(new ApiError(400, 'invalid'))).toBeNull()
    expect(saveProblem(new Error('boom'))).toBeNull()
  })
})

describe('deleteProviderText', () => {
  it('names the provider and counts its keys', () => {
    expect(deleteProviderText('Stripe', 3)).toBe('This removes Stripe and its 3 keys from AuthTracker on all your devices. It does not revoke them at Stripe.')
    expect(deleteProviderText('Acme', 1)).toBe('This removes Acme and its 1 key from AuthTracker on all your devices. It does not revoke them at Acme.')
  })
})

describe('kindChoices', () => {
  it('shows template slots plus secret and token in KINDS order', () => {
    expect(kindChoices(['publishable', 'secret', 'webhook'], '')).toEqual({
      shown: ['publishable', 'secret', 'webhook', 'token'],
      hasMore: true,
    })
    expect(kindChoices(['clientId', 'clientSecret'], '')).toEqual({
      shown: ['secret', 'clientId', 'clientSecret', 'token'],
      hasMore: true,
    })
  })

  it('always includes the selected or detected kind in KINDS order', () => {
    expect(kindChoices(['secret'], 'privateKey')).toEqual({
      shown: ['secret', 'token', 'privateKey'],
      hasMore: true,
    })
    expect(kindChoices([], 'clientId')).toEqual({
      shown: ['publishable', 'secret', 'clientId', 'token', 'connection'],
      hasMore: true,
    })
  })

  it('shows Secret key, Token, Publishable key, and Connection string for Custom providers', () => {
    expect(kindChoices([], '')).toEqual({
      shown: ['publishable', 'secret', 'token', 'connection'],
      hasMore: true,
    })
  })

  it('sets hasMore to false when every kind is already shown', () => {
    const all = ['publishable', 'secret', 'restricted', 'webhook', 'clientId', 'clientSecret', 'token', 'accessKeyId', 'connection', 'privateKey', 'projectId', 'other'] as const
    expect(kindChoices([...all], '')).toEqual({
      shown: [...all],
      hasMore: false,
    })
  })
})
