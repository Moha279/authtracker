// Encrypted backup file: the rows exactly as the server stores them. Keys stay ciphertext; nothing is decrypted here.
import type { AccountRow, CredentialRow, ProviderRow } from '../shared/types'
import { ApiError, api } from './api'
import { UserMessage } from './errors'
import { unlockVault } from './vault'

export type VaultInfo = { salt: string; checkValue: string }
export type BackupData = { vault: VaultInfo; providers: ProviderRow[]; credentials: CredentialRow[]; accounts: AccountRow[] }
export type Backup = BackupData & { format: 'authtracker-backup'; version: 1; createdAt: string }
export type RestoreBody = BackupData
export type RestoreResult = { created: number; updated: number }

// A backup file problem written for the person.
export class BackupError extends UserMessage {}

const NOT_A_BACKUP = "This file isn't an AuthTracker backup."

export function buildBackup(data: BackupData, now = new Date()): string {
  const backup: Backup = {
    format: 'authtracker-backup',
    version: 1,
    createdAt: now.toISOString(),
    vault: data.vault,
    providers: data.providers,
    credentials: data.credentials,
    accounts: data.accounts,
  }
  return JSON.stringify(backup, null, 2)
}

// Check the outline only; the server checks every row strictly before writing.
export function parseBackup(text: string): Backup {
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch {
    throw new BackupError(NOT_A_BACKUP)
  }
  const o = file as Partial<Backup> | null
  if (typeof o !== 'object' || o === null || o.format !== 'authtracker-backup') throw new BackupError(NOT_A_BACKUP)
  if (o.version !== 1) throw new BackupError('This backup was made by a different version of AuthTracker.')
  if (typeof o.createdAt !== 'string') throw new BackupError('This backup is damaged: its date is missing.')
  const { vault } = o
  if (typeof vault !== 'object' || vault === null || typeof vault.salt !== 'string' || typeof vault.checkValue !== 'string') throw new BackupError('This backup is damaged: its vault details are missing.')
  if (![o.providers, o.credentials, o.accounts].every(Array.isArray)) throw new BackupError('This backup is damaged: its lists are missing.')
  return o as Backup
}

// authtracker-backup-YYYY-MM-DD.json, using the local date.
export function backupFileName(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `authtracker-backup-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`
}

// First run: prove the password against the backup's own check value BEFORE anything is sent.
export async function restoreWithPassword(
  backup: Backup,
  password: string,
  send: (body: RestoreBody) => Promise<RestoreResult>,
): Promise<CryptoKey> {
  const key = await unlockVault(password, backup.vault.salt, backup.vault.checkValue)
  if (!key) throw new UserMessage('Wrong vault password')
  await send({ vault: backup.vault, providers: backup.providers, credentials: backup.credentials, accounts: backup.accounts })
  return key
}

export async function sendRestore(body: RestoreBody): Promise<RestoreResult> {
  try {
    return await api<RestoreResult>('/api/restore', { method: 'POST', body: JSON.stringify(body) })
  } catch (e) {
    if (e instanceof ApiError && e.code === 'different-vault') {
      throw new UserMessage('This backup is from a different vault than the one on this server. Nothing was restored.')
    }
    if (e instanceof ApiError && e.code === 'invalid') throw new UserMessage("This backup has a row that isn't valid. Nothing was restored.")
    if (e instanceof ApiError && e.code === 'too-many-rows') throw new UserMessage('This backup has too many rows (maximum 10,000). Nothing was restored.')
    if (e instanceof ApiError && e.code === 'too-large') throw new UserMessage('This backup file is too large (maximum 10 MB). Nothing was restored.')
    throw e
  }
}

// Read everything from the server and build the backup file's text.
// `fetchApi` is a parameter only so tests can pass a fake.
export async function collectBackup(fetchApi: typeof api = api): Promise<string> {
  // Old (v1) keys that have not moved yet are not part of the file, so refuse rather than save an incomplete backup.
  const old = await fetchApi<unknown[]>('/api/keys')
  if (old.length > 0) {
    throw new UserMessage(`${old.length} old keys haven't moved to the new layout yet. Lock and unlock again, then check the banner, before making a backup.`)
  }
  const [vault, providers, credentials, accounts] = await Promise.all([
    fetchApi<VaultInfo | null>('/api/vault'),
    fetchApi<ProviderRow[]>('/api/providers'),
    fetchApi<CredentialRow[]>('/api/credentials'),
    fetchApi<AccountRow[]>('/api/accounts'),
  ])
  if (!vault) throw new UserMessage('There is no vault to back up yet.')
  return buildBackup({ vault, providers, credentials, accounts })
}

// Download everything as one file.
export async function downloadBackup(): Promise<void> {
  const text = await collectBackup()
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = backupFileName()
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5_000)
}

const MAX_BACKUP_FILE_BYTES = 10 * 1024 * 1024

// Read a picked file and check its outline.
export async function readBackupFile(file: File): Promise<Backup> {
  if (file.size > MAX_BACKUP_FILE_BYTES) throw new BackupError('That file is too big to be a backup (maximum 10 MB).')
  return parseBackup(await file.text())
}

export function restoreSummary({ created, updated }: RestoreResult): string {
  return `Restored: ${created} added, ${updated} updated.`
}
