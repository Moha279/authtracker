import { checkAppUrl } from './client'
import { fromBase64, importVaultKey } from './vaultKey'

// The MCP server's settings live in the OS credential store (Windows Credential Manager),
// never in a file. Tests pass their own store so they never touch the real one.

const SERVICE = 'authtracker-mcp'
const ACCOUNTS = { url: 'url', token: 'token', vaultKey: 'vault-key' } as const

export interface SecretStore {
  get(account: string): string | null
  set(account: string, value: string): void
  delete(account: string): void
}

// Loaded only when needed, so importing this file never touches the keyring.
export async function keyringStore(): Promise<SecretStore> {
  const { Entry } = await import('@napi-rs/keyring')
  const entry = (account: string) => new Entry(SERVICE, account)
  return {
    get: (account) => entry(account).getPassword(),
    set: (account, value) => entry(account).setPassword(value),
    delete: (account) => void entry(account).deletePassword(),
  }
}

export async function saveConfig(cfg: { url: string; token: string; vaultKeyB64: string }, store?: SecretStore): Promise<void> {
  checkAppUrl(cfg.url) // throws "The app address ..." for a bad one
  if (!/^atk_[A-Za-z0-9_-]+$/.test(cfg.token)) throw new Error('That does not look like an access code (it starts with atk_)')
  let bytes: Uint8Array
  try { bytes = fromBase64(cfg.vaultKeyB64) } catch { throw new Error('The vault key is not valid base64') }
  if (bytes.length !== 32) throw new Error('The vault key must be 32 bytes')

  const s = store ?? (await keyringStore())
  s.set(ACCOUNTS.url, cfg.url)
  s.set(ACCOUNTS.token, cfg.token)
  s.set(ACCOUNTS.vaultKey, cfg.vaultKeyB64)
}

// null when setup has not been run (or any piece is missing).
export async function loadConfig(store?: SecretStore): Promise<{ url: string; token: string; vaultKey: CryptoKey } | null> {
  const s = store ?? (await keyringStore())
  const url = s.get(ACCOUNTS.url)
  const token = s.get(ACCOUNTS.token)
  const keyB64 = s.get(ACCOUNTS.vaultKey)
  if (!url || !token || !keyB64) return null
  return { url, token, vaultKey: await importVaultKey(fromBase64(keyB64)) }
}

export async function forgetConfig(store?: SecretStore): Promise<void> {
  const s = store ?? (await keyringStore())
  for (const account of Object.values(ACCOUNTS)) s.delete(account)
}
