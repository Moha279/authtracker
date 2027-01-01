import type { AccountRow, CredentialData, CredentialRow, ProviderMeta, ProviderRow } from '../../src/shared/types'
import { openCredential, openMeta } from '../../src/web/credentials'

// Reads the vault from the AuthTracker app with the read-only access code, then decrypts it here.

export interface Raw { providers: ProviderRow[]; credentials: CredentialRow[]; accounts: AccountRow[] }

// Decrypted data the tools work on. `unreadable` counts rows that would not decrypt.
export interface Snapshot {
  providers: { id: string; name: string; meta: ProviderMeta }[]
  credentials: { id: string; providerId: string; data: CredentialData }[]
  accounts: AccountRow[]
  unreadable: number
}

export const AUTH_MESSAGE =
  'Access code is wrong, expired, or revoked — create a new one in Settings → Connect AI tool, then run npm run mcp:setup'
export const EXPIRED_MESSAGE =
  'Access code has expired — create a new one in Settings → Connect AI tool, then run npm run mcp:setup'

export class AuthError extends Error {
  constructor(message = AUTH_MESSAGE) { super(message) }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
])

// Detects untrusted/invalid TLS certificate failures (such as a local mkcert CA not yet trusted by Node).
export function isTlsError(err: unknown): boolean {
  let cur: unknown = err
  for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
    const code = (cur as { code?: unknown }).code
    if (typeof code === 'string' && TLS_ERROR_CODES.has(code)) return true
    cur = (cur as { cause?: unknown }).cause
  }
  return false
}

// The access code may only travel over https, or plain http to this computer.
export function checkAppUrl(url: string): URL {
  let u: URL
  try { u = new URL(url) } catch { throw new Error('The app address is not a valid URL') }
  if (u.protocol === 'https:') return u
  if (u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname)) return u
  throw new Error('The app address must use https (plain http only for localhost)')
}

export async function fetchSnapshot(cfg: { url: string; token: string }, fetchFn: typeof fetch = fetch): Promise<Raw> {
  const base = checkAppUrl(cfg.url)
  const get = async (path: string): Promise<unknown> => {
    let res: Response
    try {
      // redirect: 'error' so the access code is never sent on to another host.
      res = await fetchFn(new URL(path, base).href, { headers: { authorization: `Bearer ${cfg.token}` }, redirect: 'error' })
    } catch (err) {
      if (isTlsError(err)) {
        throw new Error(`TLS certificate for ${base.origin} was not trusted. If you use a local CA (such as mkcert), set NODE_EXTRA_CA_CERTS to your CA root certificate file.`)
      }
      throw new Error(`Could not reach AuthTracker at ${base.origin}. Is it running?`)
    }
    if (res.status === 401) {
      const err = (await res.json().catch(() => null)) as { error?: unknown } | null
      throw new AuthError(err?.error === 'token-expired' ? EXPIRED_MESSAGE : AUTH_MESSAGE)
    }
    if (res.status === 429) {
      const wait = res.headers.get('retry-after')
      const hint = wait && /^\d+$/.test(wait) ? ` Wait ${wait}s and try again.` : ' Wait a moment and try again.'
      throw new Error(`AuthTracker is temporarily rate-limiting requests (429).${hint}`)
    }
    if (!res.ok) throw new Error(`AuthTracker answered ${res.status} for ${path}`)
    const body: unknown = await res.json().catch(() => null)
    if (!Array.isArray(body)) throw new Error(`AuthTracker sent an unexpected answer for ${path}`)
    return body
  }
  const [providers, credentials, accounts] = await Promise.all([get('/api/providers'), get('/api/credentials'), get('/api/accounts')])
  return { providers, credentials, accounts } as Raw
}

// Decrypts everything; a row that will not open is skipped and counted instead of failing the whole call.
export async function openSnapshot(key: CryptoKey, raw: Raw): Promise<Snapshot> {
  let unreadable = 0
  const providers: Snapshot['providers'] = []
  for (const p of raw.providers) {
    try {
      providers.push({ id: p.id, name: p.name, meta: await openMeta(key, p.meta) })
    } catch {
      unreadable++
      providers.push({ id: p.id, name: p.name, meta: { template: 'Custom', loginId: null, org: '', dashboardUrl: '', notes: '' } })
    }
  }
  const credentials: Snapshot['credentials'] = []
  for (const c of raw.credentials) {
    try {
      credentials.push({ id: c.id, providerId: c.providerId, data: await openCredential(key, c.data) })
    } catch {
      unreadable++
    }
  }
  return { providers, credentials, accounts: raw.accounts, unreadable }
}
