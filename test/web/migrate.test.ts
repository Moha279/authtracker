import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import type { ApiKeyRow, CredentialRow, ProviderRow } from '../../src/shared/types'
import { ApiError } from '../../src/web/api'
import { openCredential, openMeta, sealCredential } from '../../src/web/credentials'
import { migrateV1Keys, type MigrateIO } from '../../src/web/migrate'
import { createVault, encryptKey } from '../../src/web/vault'

// An in-memory server: old rows, providers and credentials.
function fakeIO(old: ApiKeyRow[]) {
  const state = { old: [...old], providers: [] as ProviderRow[], credentials: [] as CredentialRow[], n: 0 }
  const fail = { deleteOnCall: 0, deleteCalls: 0, createCredential: false }
  const now = '2026-11-25T00:00:00.000Z'
  const io: MigrateIO = {
    listOld: async () => [...state.old],
    listProviders: async () => [...state.providers],
    listCredentials: async () => [...state.credentials],
    createProvider: async (name, meta) => {
      const row = { id: `p${++state.n}`, name, meta, createdAt: now, updatedAt: now }
      state.providers.push(row)
      return row
    },
    createCredential: async (providerId, data) => {
      if (fail.createCredential) throw new Error('boom')
      const row = { id: `c${++state.n}`, providerId, data, createdAt: now, updatedAt: now }
      state.credentials.push(row)
      return row
    },
    deleteOld: async (id) => {
      if (++fail.deleteCalls === fail.deleteOnCall) throw new Error('network')
      state.old = state.old.filter((r) => r.id !== id)
    },
  }
  return { io, state, fail }
}

async function oldRows(key: CryptoKey): Promise<ApiKeyRow[]> {
  const rows: [string, string, 'secret' | 'public', string][] = [
    ['o1', 'Stripe', 'secret', 'sk_live_one'],
    ['o2', 'stripe', 'public', 'pk_live_two'],
    ['o3', 'Acme', 'secret', 'acme-three'],
    ['o4', 'Acme', 'secret', 'acme-four'],
  ]
  return Promise.all(rows.map(async ([id, provider, type, v]) => ({ id, provider, type, ciphertext: await encryptKey(key, v), createdAt: '2026-01-01' })))
}

async function plaintexts(key: CryptoKey, s: { credentials: CredentialRow[] }) {
  return Promise.all(s.credentials.map(async (c) => (await openCredential(key, c.data)).value))
}

describe('migrateV1Keys', () => {
  it('moves 4 keys into 2 providers and empties v1', async () => {
    const { key } = await createVault('pw')
    const { io, state } = fakeIO(await oldRows(key))
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 4, skipped: 0 })
    expect(state.providers).toHaveLength(2)
    expect(state.credentials).toHaveLength(4)
    expect(state.old).toHaveLength(0)
    expect((await plaintexts(key, state)).sort()).toEqual(['acme-four', 'acme-three', 'pk_live_two', 'sk_live_one'])
    const stripe = state.providers.find((p) => p.name === 'Stripe')!
    const meta = await openMeta(key, stripe.meta)
    expect(meta.template).toBe('Stripe')
    expect(meta.dashboardUrl).toContain('stripe.com')
    expect((await openMeta(key, state.providers.find((p) => p.name === 'Acme')!.meta)).template).toBe('Custom')
    const kinds = await Promise.all(state.credentials.map(async (c) => (await openCredential(key, c.data)).kind))
    expect(kinds.sort()).toEqual(['publishable', 'secret', 'secret', 'secret'])
    const first = await openCredential(key, state.credentials[0].data)
    expect(first.env).toBe('none')
    expect(first.label).toBe('Secret key')
    expect(first.notes).toBe('migrated:o1')
  })

  it('survives an interrupted delete and finishes on the second run without duplicates', async () => {
    const { key } = await createVault('pw')
    const { io, state, fail } = fakeIO(await oldRows(key))
    fail.deleteOnCall = 3
    await expect(migrateV1Keys(key, io)).rejects.toThrow('network')
    expect(state.old).toHaveLength(2) // row 3 was created in v2 but not deleted from v1
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 2, skipped: 0 })
    expect(state.credentials).toHaveLength(4)
    expect(state.providers).toHaveLength(2)
    expect(state.old).toHaveLength(0)
    expect((await plaintexts(key, state)).sort()).toEqual(['acme-four', 'acme-three', 'pk_live_two', 'sk_live_one'])
  })

  it('deletes nothing when createCredential fails', async () => {
    const { key } = await createVault('pw')
    const { io, state, fail } = fakeIO(await oldRows(key))
    fail.createCredential = true
    await expect(migrateV1Keys(key, io)).rejects.toThrow('boom')
    expect(state.old).toHaveLength(4)
    expect(state.credentials).toHaveLength(0)
  })

  it('does not delete when the read-back does not find the new credential', async () => {
    const { key } = await createVault('pw')
    const { io, state } = fakeIO(await oldRows(key))
    io.listCredentials = async () => []
    await expect(migrateV1Keys(key, io)).rejects.toThrow()
    expect(state.old).toHaveLength(4)
  })

  it('skips and keeps rows it cannot decrypt, and still moves the rest', async () => {
    const { key } = await createVault('pw')
    const other = (await createVault('other')).key
    const rows = await oldRows(key)
    rows[1] = { ...rows[1], ciphertext: await encryptKey(other, 'wrong-key-value') }
    const { io, state } = fakeIO(rows)
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 3, skipped: 1 })
    expect(state.old.map((r) => r.id)).toEqual(['o2'])
    expect(state.credentials).toHaveLength(3)
  })

  it('an unreadable existing credential neither stops the run nor counts as a match', async () => {
    const { key } = await createVault('pw')
    const { io, state } = fakeIO(await oldRows(key))
    const p = await io.createProvider('Stripe', await encryptKey(key, '{}'))
    state.credentials.push({ id: 'junk', providerId: p.id, data: 'v1.garbage', createdAt: '', updatedAt: '' })
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 4, skipped: 0 })
    expect(state.credentials).toHaveLength(5) // junk + 4 new
    expect(state.old).toHaveLength(0)
  })

  it('finds the marker under any provider, so a second device does not duplicate', async () => {
    const { key } = await createVault('pw')
    const rows = await oldRows(key)
    const { io, state } = fakeIO([rows[0]])
    // Another device already moved o1, but under a provider named differently.
    const other = await io.createProvider('Stripe Old', await encryptKey(key, '{}'))
    await io.createCredential(other.id, await sealCredential(key, {
      label: 'Secret key', kind: 'secret', env: 'none', value: 'sk_live_one', envName: '', usedIn: '',
      notes: 'migrated:o1', expires: '', rotated: '', previous: null,
    }))
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 1, skipped: 0 })
    expect(state.credentials).toHaveLength(1)
    expect(state.old).toHaveLength(0)
  })

  it('treats a 404 from deleteOld as already deleted', async () => {
    const { key } = await createVault('pw')
    const { io, state } = fakeIO(await oldRows(key))
    io.deleteOld = async (id) => {
      state.old = state.old.filter((r) => r.id !== id)
      throw new ApiError(404, 'not-found')
    }
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 4, skipped: 0 })
    expect(state.old).toHaveLength(0)
  })

  it('skips a value that is too large and keeps going', async () => {
    const { key } = await createVault('pw')
    const rows = await oldRows(key)
    rows[0] = { ...rows[0], ciphertext: await encryptKey(key, 'x'.repeat(20_000)) }
    const { io, state } = fakeIO(rows)
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 3, skipped: 1 })
    expect(state.old.map((r) => r.id)).toEqual(['o1'])
    expect(state.credentials).toHaveLength(3)
  })

  it('skips a row whose provider the server refuses (400) and keeps going', async () => {
    const { key } = await createVault('pw')
    const { io, state } = fakeIO(await oldRows(key))
    const create = io.createProvider
    io.createProvider = async (name, meta) => {
      if (name === 'Acme') throw new ApiError(400, 'invalid')
      return create(name, meta)
    }
    expect(await migrateV1Keys(key, io)).toEqual({ moved: 2, skipped: 2 })
    expect(state.old.map((r) => r.id)).toEqual(['o3', 'o4'])
  })
})
