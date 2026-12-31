import { normalizeProvider, providerKey } from '../shared/providers'
import type { ApiKeyRow, CredentialData, CredentialRow, ProviderMeta, ProviderRow } from '../shared/types'
import { ApiError, api, postJson } from './api'
import { KINDS, TooLargeError, openCredential, sealCredential, sealMeta } from './credentials'
import { TEMPLATES } from './templates'
import { decryptKey } from './vault'

// Everything the migration needs from the server. Tests pass a fake.
export interface MigrateIO {
  listOld(): Promise<ApiKeyRow[]>
  listProviders(): Promise<ProviderRow[]>
  listCredentials(): Promise<CredentialRow[]>
  createProvider(name: string, meta: string): Promise<ProviderRow>
  createCredential(providerId: string, data: string): Promise<CredentialRow>
  deleteOld(id: string): Promise<void>
}

export const realIO: MigrateIO = {
  listOld: () => api<ApiKeyRow[]>('/api/keys'),
  listProviders: () => api<ProviderRow[]>('/api/providers'),
  listCredentials: () => api<CredentialRow[]>('/api/credentials'),
  createProvider: (name, meta) => postJson<ProviderRow>('/api/providers', { name, meta }),
  createCredential: (providerId, data) => postJson<CredentialRow>('/api/credentials', { providerId, data }),
  deleteOld: async (id) => { await api('/api/keys/' + encodeURIComponent(id), { method: 'DELETE' }) },
}

// Does any credential (under any provider) already carry our marker?
// Searching all of them stops a second device from adding a duplicate.
// A record that cannot be opened is ignored: it is never a match.
async function hasMarker(key: CryptoKey, credentials: CredentialRow[], marker: string): Promise<boolean> {
  for (const c of credentials) {
    try {
      if ((await openCredential(key, c.data)).notes.includes(marker)) return true
    } catch { /* unreadable: not a match, keep going */ }
  }
  return false
}

// A row the server or the size check will never accept: skip it instead of stopping the run.
const isRejected = (e: unknown): boolean => e instanceof TooLargeError || (e instanceof ApiError && e.status === 400)

// Copies each v1 key into v2, checks it is there, and only then deletes the v1 row.
// Safe to run again after an interruption: the marker in notes prevents duplicates.
export async function migrateV1Keys(
  key: CryptoKey,
  io: MigrateIO = realIO,
): Promise<{ moved: number; skipped: number }> {
  const providers = await io.listProviders()
  let moved = 0
  let skipped = 0

  for (const old of await io.listOld()) {
    let value: string
    try {
      value = await decryptKey(key, old.ciphertext)
    } catch {
      skipped++ // wrong key or corrupt: leave it in v1
      continue
    }

    try {
      await moveOne(key, io, providers, old, value)
    } catch (e) {
      if (!isRejected(e)) throw e
      skipped++ // too large or refused: leave it in v1
      continue
    }
    moved++
  }
  return { moved, skipped }
}

// Copy one v1 row into v2, check it arrived, then delete the v1 row.
async function moveOne(key: CryptoKey, io: MigrateIO, providers: ProviderRow[], old: ApiKeyRow, value: string): Promise<void> {
  // Reuse the provider (case-insensitive) or create it.
  const name = normalizeProvider(old.provider)
  let provider = providers.find((p) => providerKey(p.name) === providerKey(name))
  if (!provider) {
    const template = Object.keys(TEMPLATES).find((t) => t.toLowerCase() === name.toLowerCase()) ?? 'Custom'
    const meta: ProviderMeta = { template, loginId: null, org: '', dashboardUrl: TEMPLATES[template].dashboardUrl, notes: '' }
    provider = await io.createProvider(name, await sealMeta(key, meta))
    providers.push(provider)
  }

  const marker = `migrated:${old.id}`
  if (!(await hasMarker(key, await io.listCredentials(), marker))) {
    const kind = old.type === 'public' ? 'publishable' : 'secret'
    const data: CredentialData = {
      label: KINDS[kind].label, kind, env: 'none', value, envName: '', usedIn: '',
      notes: marker, expires: '', rotated: '', previous: null,
    }
    const created = await io.createCredential(provider.id, await sealCredential(key, data))
    // Read it back: only a credential we can see on the server lets us delete the old row.
    if (!(await io.listCredentials()).some((c) => c.id === created.id)) throw new Error('Migration check failed')
  }

  try {
    await io.deleteOld(old.id)
  } catch (e) {
    // 404: another device already deleted it, which is what we wanted.
    if (!(e instanceof ApiError && e.status === 404)) throw e
  }
}
