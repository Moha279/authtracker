import { api } from '../api'
import { readBackupFile, restoreWithPassword, sendRestore, type Backup } from '../backup'
import { errorBox, h, onSubmit } from '../dom'
import { UserMessage, friendlyError } from '../errors'
import { createVault, saveDeviceKey, unlockVault } from '../vault'
import { passwordField, showAuthCard } from './setup'

export type VaultInfo = { salt: string; checkValue: string }

const WARNING = "If you forget this password, it can't be reset or recovered — you won't be able to unlock new devices or restore backups."
const MIN_LENGTH = 8

// Screen 3: signed in, no vault yet. Pick the vault password (typed twice).
export function createVaultScreen(root: HTMLElement, done: (key: CryptoKey) => void | Promise<void>): void {
  const { el: firstEl, input: first } = passwordField('pw1', 'new-password')
  const { el: secondEl, input: second } = passwordField('pw2', 'new-password')
  const button = h('button', { type: 'submit', class: 'primary' }, 'Create vault')
  const error = errorBox()
  const form = h(
    'form',
    { novalidate: '' },
    h('label', { for: 'pw1' }, 'Vault password'),
    firstEl,
    h('label', { for: 'pw2' }, 'Type it again'),
    secondEl,
    button,
    error,
  )
  onSubmit(form, button, error, async () => {
    if (first.value.length < MIN_LENGTH) throw new UserMessage(`Use at least ${MIN_LENGTH} characters.`)
    if (first.value !== second.value) throw new UserMessage("The two passwords don't match.")
    const { salt, checkValue, key } = await createVault(first.value)
    await api('/api/vault', { method: 'PUT', body: JSON.stringify({ salt, checkValue }) })
    await saveDeviceKey(key).catch(() => {})
    first.value = ''
    second.value = ''
    await done(key)
  })
  const restore = h('button', { type: 'button', class: 'auth-secondary' }, 'Restore from backup')
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: '', 'aria-label': 'Backup file' })
  const restoreError = errorBox()
  restore.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    restoreError.textContent = ''
    if (!file) return
    readBackupFile(file)
      .then((backup) => restoreScreen(root, backup, done, () => createVaultScreen(root, done)))
      .catch((e) => { restoreError.textContent = friendlyError(e) })
  })
  showAuthCard(
    root,
    'lock',
    'Create vault password',
    h('p', { class: 'auth-lead' }, 'This password locks your API keys on this device. It never leaves your browser.'),
    h('p', { class: 'warning' }, WARNING),
    form,
    h('hr', { class: 'auth-sep' }),
    h('p', { class: 'muted auth-lead' }, 'Moving from another AuthTracker? Restore your encrypted backup instead.'),
    restore,
    fileInput,
    restoreError,
  )
}

// First run, with a backup picked: ask for the backup's vault password. The password is checked
// on this device first; nothing is sent to the server unless it is right.
function restoreScreen(root: HTMLElement, backup: Backup, done: (key: CryptoKey) => void | Promise<void>, back: () => void): void {
  const { el: inputEl, input } = passwordField('restore-pw', 'current-password')
  const button = h('button', { type: 'submit', class: 'primary' }, 'Restore')
  const cancel = h('button', { type: 'button', class: 'link' }, 'Back')
  const error = errorBox()
  const form = h('form', { novalidate: '' }, h('label', { for: 'restore-pw' }, 'Vault password of this backup'), inputEl, button, error)
  cancel.addEventListener('click', back)
  onSubmit(form, button, error, async () => {
    const key = await restoreWithPassword(backup, input.value, sendRestore)
    await saveDeviceKey(key).catch(() => {})
    input.value = ''
    await done(key)
  })
  showAuthCard(
    root,
    'lock',
    'Restore from backup',
    h('p', { class: 'auth-lead' }, `Backup from ${String(backup.createdAt).slice(0, 10)}: ${backup.providers.length} providers, ${backup.credentials.length} keys, ${backup.accounts.length} logins.`),
    form,
    h('p', { class: 'auth-foot' }, cancel),
  )
}

// Screen 4: vault exists, but this device has no key yet.
export function enterVaultScreen(root: HTMLElement, vault: VaultInfo, done: (key: CryptoKey) => void | Promise<void>): void {
  const { el: inputEl, input } = passwordField('pw', 'current-password')
  const button = h('button', { type: 'submit', class: 'primary' }, 'Unlock vault')
  const error = errorBox()
  const form = h(
    'form',
    { novalidate: '' },
    h('label', { for: 'pw' }, 'Vault password'),
    inputEl,
    button,
    error,
  )
  onSubmit(form, button, error, async () => {
    const key = await unlockVault(input.value, vault.salt, vault.checkValue)
    if (!key) throw new UserMessage('Wrong vault password')
    await saveDeviceKey(key).catch(() => {})
    input.value = ''
    await done(key)
  })
  showAuthCard(root, 'lock', 'Enter vault password', form)
}
