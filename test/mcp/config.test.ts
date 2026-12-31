import { describe, expect, it } from 'vitest'
import type { CredentialData } from '../../src/shared/types'
import { openCredential, sealCredential } from '../../src/web/credentials'
import { createVault } from '../../src/web/vault'
import { forgetConfig, loadConfig, saveConfig, type SecretStore } from '../../mcp/src/config'
import { deriveVaultKeyBytes } from '../../mcp/src/vaultKey'

// A fake keyring so tests never touch the real Windows Credential Manager.
function memoryStore(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    get: (a) => map.get(a) ?? null,
    set: (a, v) => void map.set(a, v),
    delete: (a) => void map.delete(a),
  }
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

describe('config in the keyring', () => {
  it('saves and loads url, access code and a usable vault key', async () => {
    const { key, salt } = await createVault('pw')
    const data: CredentialData = {
      label: '', kind: 'secret', env: 'none', value: 'sk_x', envName: '', usedIn: '', notes: '', expires: '', rotated: '', previous: null,
    }
    const ct = await sealCredential(key, data)
    const store = memoryStore()
    await saveConfig({ url: 'https://t.example.dev', token: 'atk_abc', vaultKeyB64: b64(await deriveVaultKeyBytes('pw', salt)) }, store)
    expect([...store.map.keys()].sort()).toEqual(['token', 'url', 'vault-key'])

    const cfg = await loadConfig(store)
    expect(cfg).toMatchObject({ url: 'https://t.example.dev', token: 'atk_abc' })
    expect((await openCredential(cfg!.vaultKey, ct)).value).toBe('sk_x')
  })

  it('returns null when anything is missing, and forget removes everything', async () => {
    const store = memoryStore()
    expect(await loadConfig(store)).toBeNull()
    await saveConfig({ url: 'http://localhost:8787', token: 'atk_abc', vaultKeyB64: b64(new Uint8Array(32)) }, store)
    store.map.delete('token')
    expect(await loadConfig(store)).toBeNull()
    await forgetConfig(store)
    expect(store.map.size).toBe(0)
  })

  it('refuses a bad vault key, access code or address', async () => {
    const store = memoryStore()
    const good = { url: 'https://t.example.dev', token: 'atk_abc', vaultKeyB64: b64(new Uint8Array(32)) }
    await expect(saveConfig({ ...good, vaultKeyB64: b64(new Uint8Array(16)) }, store)).rejects.toThrow(/vault key/)
    await expect(saveConfig({ ...good, token: 'nope' }, store)).rejects.toThrow(/access code/)
    await expect(saveConfig({ ...good, url: 'ftp://x' }, store)).rejects.toThrow(/address/)
    expect(store.map.size).toBe(0)
  })
})
