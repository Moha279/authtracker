import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import {
  clearDeviceKey, createVault, decryptKey, encryptKey, loadDeviceKey, saveDeviceKey, unlockVault, verifyDeviceKey,
} from '../../src/web/vault'

describe('vault', () => {
  it('round-trips a secret', async () => {
    const { key } = await createVault('pw-1')
    const ct = await encryptKey(key, 'sk-secret')
    expect(ct).toMatch(/^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/)
    expect(await decryptKey(key, ct)).toBe('sk-secret')
  })

  it('produces different ciphertext each time', async () => {
    const { key } = await createVault('pw-1')
    expect(await encryptKey(key, 'same')).not.toBe(await encryptKey(key, 'same'))
  })

  it('derived key is not extractable', async () => {
    const { key } = await createVault('pw-1')
    expect(key.extractable).toBe(false)
  })

  it('unlocks with the right password and decrypts older data', async () => {
    const { key, salt, checkValue } = await createVault('right')
    const ct = await encryptKey(key, 'hello')
    const again = await unlockVault('right', salt, checkValue)
    expect(again).not.toBeNull()
    expect(await decryptKey(again!, ct)).toBe('hello')
  })

  it('returns null for a wrong password or malformed check value', async () => {
    const { salt, checkValue } = await createVault('right')
    expect(await unlockVault('wrong', salt, checkValue)).toBeNull()
    expect(await unlockVault('right', salt, 'garbage')).toBeNull()
  })

  it('throws a clear error on tampered ciphertext', async () => {
    const { key } = await createVault('pw-1')
    const ct = await encryptKey(key, 'x')
    const [v, iv, data] = ct.split('.')
    const flipped = (data[0] === 'A' ? 'B' : 'A') + data.slice(1)
    await expect(decryptKey(key, `${v}.${iv}.${flipped}`)).rejects.toThrow(/decrypt/i)
    await expect(decryptKey(key, 'nope')).rejects.toThrow(/decrypt/i)
  })

  it('saves, loads and clears the device key', async () => {
    const { key } = await createVault('pw-1')
    const ct = await encryptKey(key, 'dev')
    await saveDeviceKey(key)
    const loaded = await loadDeviceKey()
    expect(loaded).not.toBeNull()
    expect(await decryptKey(loaded!, ct)).toBe('dev')
    await clearDeviceKey()
    expect(await loadDeviceKey()).toBeNull()
  })

  it('verifies a cached device key against checkValue', async () => {
    const first = await createVault('pw-1')
    const second = await createVault('pw-2')
    expect(await verifyDeviceKey(first.key, first.checkValue)).toBe(true)
    expect(await verifyDeviceKey(second.key, first.checkValue)).toBe(false)
    expect(await verifyDeviceKey(first.key, 'malformed')).toBe(false)
  })
})
