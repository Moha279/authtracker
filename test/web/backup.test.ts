import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { MAX_RESTORE_BYTES, MAX_RESTORE_ROWS } from '../../src/shared/limits'
import { BackupError, backupFileName, backupLimitWarning, buildBackup, collectBackup, parseBackup, readBackupFile, restoreWithPassword, sendRestore, type RestoreBody } from '../../src/web/backup'
import { createVault } from '../../src/web/vault'

const data = {
  vault: { salt: 'c2FsdA==', checkValue: 'v1.AAAA.BBBB' },
  providers: [{ id: 'p1', name: 'Stripe', meta: 'v1.AA.BB', createdAt: 't', updatedAt: 't' }],
  credentials: [{ id: 'c1', providerId: 'p1', data: 'v1.AA.BB', createdAt: 't', updatedAt: 't' }],
  accounts: [],
}

describe('buildBackup / parseBackup', () => {
  it('round-trips and tags the file', () => {
    const parsed = parseBackup(buildBackup(data, new Date('2026-11-26T10:00:00Z')))
    expect(parsed).toMatchObject({ format: 'authtracker-backup', version: 1, createdAt: '2026-11-26T10:00:00.000Z', ...data })
  })

  it('rejects other JSON, bad JSON and other versions with a readable message', () => {
    const v2 = JSON.stringify({ format: 'authtracker-backup', version: 2, createdAt: 'x', vault: data.vault, providers: [], credentials: [], accounts: [] })
    for (const text of ['{"hello":1}', 'not json', '[]', 'null', v2]) {
      expect(() => parseBackup(text)).toThrow(BackupError)
    }
    expect(() => parseBackup('{"hello":1}')).toThrow(/AuthTracker backup/)
    const noVault = JSON.stringify({ format: 'authtracker-backup', version: 1, createdAt: 'x', vault: {}, providers: [], credentials: [], accounts: [] })
    expect(() => parseBackup(noVault)).toThrow(BackupError)
  })

  it('rejects a missing or wrongly typed top-level field with a BackupError', () => {
    const good = { format: 'authtracker-backup', version: 1, createdAt: '2026-11-26T10:00:00.000Z', ...data }
    for (const bad of [{ createdAt: undefined }, { createdAt: 5 }, { providers: {} }, { credentials: 'x' }, { accounts: null }, { vault: null }, { vault: { salt: 1, checkValue: 'v1.A.B' } }]) {
      expect(() => parseBackup(JSON.stringify({ ...good, ...bad })), JSON.stringify(bad)).toThrow(BackupError)
    }
    expect(() => parseBackup(JSON.stringify(good))).not.toThrow()
  })

  it('names the file with the local date', () => {
    expect(backupFileName(new Date(2026, 10, 5, 23, 59))).toBe('authtracker-backup-2026-11-05.json')
  })
})

describe('restoreWithPassword', () => {
  async function setup() {
    const { salt, checkValue } = await createVault('right-password')
    return parseBackup(buildBackup({ ...data, vault: { salt, checkValue } }))
  }

  it('sends nothing when the password is wrong', async () => {
    const backup = await setup()
    const sent: RestoreBody[] = []
    await expect(
      restoreWithPassword(backup, 'wrong-password', async (b) => { sent.push(b); return { created: 0, updated: 0 } }),
    ).rejects.toThrow('Wrong vault password')
    expect(sent).toEqual([])
  })

  it('sends the backup once the password is right and returns the key', async () => {
    const backup = await setup()
    const sent: RestoreBody[] = []
    const key = await restoreWithPassword(backup, 'right-password', async (b) => { sent.push(b); return { created: 2, updated: 0 } })
    expect(key.type).toBe('secret')
    expect(sent).toEqual([{ vault: backup.vault, providers: data.providers, credentials: data.credentials, accounts: [] }])
  })

  it('passes on a server refusal and gives no key', async () => {
    const backup = await setup()
    await expect(restoreWithPassword(backup, 'right-password', async () => { throw new Error('409') })).rejects.toThrow('409')
  })
})

describe('collectBackup', () => {
  const fakeApi = (keys: unknown[]) =>
    (async (path: string) => {
      if (path === '/api/keys') return keys
      if (path === '/api/vault') return data.vault
      if (path === '/api/providers') return data.providers
      if (path === '/api/credentials') return data.credentials
      return data.accounts
    }) as unknown as typeof import('../../src/web/api').api

  it('builds the file when no old keys are left', async () => {
    expect(parseBackup(await collectBackup(fakeApi([])))).toMatchObject({ vault: data.vault })
  })

  it('refuses while old v1 keys have not moved yet', async () => {
    await expect(collectBackup(fakeApi([{ id: 'k1' }, { id: 'k2' }]))).rejects.toThrow(
      "2 old keys haven't moved to the new layout yet. Lock and unlock again, then check the banner, before making a backup.",
    )
  })
})

describe('backup size limits', () => {
  it('rejects files over 20 MB before reading and compact payloads over 10 MB after parsing', async () => {
    const huge = new File(['x'], 'huge.json', { type: 'application/json' })
    Object.defineProperty(huge, 'size', { value: 20 * 1024 * 1024 + 1 })
    await expect(readBackupFile(huge)).rejects.toThrow(/10 MB/)

    const bigCompact = buildBackup({
      ...data,
      accounts: [{
        id: 'a1', name: 'X', url: '', email: 'a@b.c', method: 'email', methods: ['email'],
        tfa: 'unknown', recoveryLocation: 'r'.repeat(10 * 1024 * 1024), workspace: '', billing: '',
        createdAt: 't', updatedAt: 't',
      }],
    })
    await expect(readBackupFile(new File([bigCompact], 'big.json', { type: 'application/json' }))).rejects.toThrow(/10 MB/)
  })

  it('builds compact JSON and maps server 413 too-large to a clear message', async () => {
    expect(buildBackup(data, new Date('2026-11-26T10:00:00Z'))).not.toContain('\n')
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'too-large' }), { status: 413, headers: { 'content-type': 'application/json' } }),
    )
    try {
      await expect(sendRestore(data)).rejects.toThrow('This backup file is too large (maximum 10 MB). Nothing was restored.')
    } finally {
      spy.mockRestore()
    }
  })

  it('warns when downloaded backups exceed byte or row restore limits', () => {
    expect(backupLimitWarning(MAX_RESTORE_BYTES, MAX_RESTORE_ROWS)).toBeNull()
    expect(backupLimitWarning(MAX_RESTORE_BYTES + 1, 10)).toBe('It exceeds the 10 MB in-app restore limit.')
    expect(backupLimitWarning(1024, MAX_RESTORE_ROWS + 1)).toBe('It exceeds the 10,000-row in-app restore limit.')
    expect(backupLimitWarning(MAX_RESTORE_BYTES + 1, MAX_RESTORE_ROWS + 1)).toBe(
      'It exceeds the 10 MB in-app restore limit. It exceeds the 10,000-row in-app restore limit.',
    )
  })
})
