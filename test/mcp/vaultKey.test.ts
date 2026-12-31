import { describe, expect, it } from 'vitest'
import type { CredentialData } from '../../src/shared/types'
import { openCredential, sealCredential } from '../../src/web/credentials'
import { createVault } from '../../src/web/vault'
import { deriveVaultKeyBytes, importVaultKey } from '../../mcp/src/vaultKey'

const data: CredentialData = {
  label: 'Secret key', kind: 'secret', env: 'test', value: 'sk_test_1234567890', envName: 'STRIPE_SECRET_KEY',
  usedIn: '', notes: '', expires: '', rotated: '', previous: null,
}

describe('vault key for the MCP server', () => {
  it('opens a credential sealed by the web app', async () => {
    const { key, salt } = await createVault('correct horse')
    const ct = await sealCredential(key, data)
    const bytes = await deriveVaultKeyBytes('correct horse', salt)
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(bytes.length).toBe(32)
    expect(await openCredential(await importVaultKey(bytes), ct)).toEqual(data)
  })

  it('normalizes the password to NFC like the web app', async () => {
    const { key, salt } = await createVault('café')
    const ct = await sealCredential(key, data)
    const bytes = await deriveVaultKeyBytes('café', salt)
    expect((await openCredential(await importVaultKey(bytes), ct)).value).toBe(data.value)
  })

  it('a wrong password cannot open it, and the key bytes cannot be read back', async () => {
    const { key, salt } = await createVault('right')
    const ct = await sealCredential(key, data)
    const wrong = await importVaultKey(await deriveVaultKeyBytes('wrong', salt))
    await expect(openCredential(wrong, ct)).rejects.toThrow(/Could not decrypt/)
    expect(wrong.extractable).toBe(false)
  })
})
