import { postJson } from '../api'
import { downloadBackup, readBackupFile, restoreSummary, sendRestore } from '../backup'
import { errorBox, h, onClick } from '../dom'
import { friendlyError } from '../errors'
import { clearDeviceKey } from '../vault'
import { forgetActive, lockNow as lockApp } from '../lock'
import { clearCopiedSecret, copySecret } from '../clipboard'
import { openAiConnect } from './aiConnect'
import { icon } from './credentialSheet'

// The settings menu in the header: "Add a device", "Connect AI tool", backup and restore, "Lock now", and "Sign out".
export function settingsMenu(onSignedOut: () => void, onLock: () => void, onRestored: (summary: string) => void): { element: HTMLElement; destroy: () => void } {
  const toggle = h('button', { type: 'button', class: 'icon', 'aria-label': 'Settings', 'aria-expanded': 'false' }, icon('gear'))
  const addDevice = h('button', { type: 'button', class: 'menu-item' }, icon('device'), 'Add a device')
  const connectAi = h('button', { type: 'button', class: 'menu-item' }, icon('sparkle'), 'Connect AI tool')
  const download = h('button', { type: 'button', class: 'menu-item' }, icon('download'), 'Download encrypted backup')
  const restore = h('button', { type: 'button', class: 'menu-item' }, icon('upload'), 'Restore backup')
  const restoreHint = h('p', { class: 'menu-hint' }, 'Keys stay encrypted in backups, but logins and provider names are readable — keep backup files private. Restoring an older backup can bring back things you deleted since.')
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: '', 'aria-label': 'Backup file' })
  const status = h('p', { class: 'muted', role: 'status' })
  const lockNow = h('button', { type: 'button', class: 'menu-item' }, icon('lock'), 'Lock now')
  const signOut = h('button', { type: 'button', class: 'menu-item' }, icon('logout'), 'Sign out')
  const code = h('p', { class: 'code' })
  const copyCode = h('button', { type: 'button' }, 'Copy code')
  const hint = h('p', { class: 'muted' }, 'valid for 10 minutes')
  const deviceBox = h('div', { class: 'menu-inline', hidden: '' }, code, copyCode, hint)
  const error = errorBox()
  const menu = h(
    'div',
    { class: 'menu', hidden: '' },
    addDevice, deviceBox, connectAi,
    h('hr', { class: 'menu-sep' }),
    download, restore, restoreHint, fileInput,
    h('hr', { class: 'menu-sep' }),
    lockNow, signOut,
    status, error,
  )
  const container = h('div', { class: 'settings' }, toggle, menu)

  let rawCode = ''
  let closeAi: (() => void) | undefined
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  function closeMenu() {
    if (menu.hidden) return
    menu.hidden = true
    toggle.setAttribute('aria-expanded', 'false')
    rawCode = ''
    code.textContent = ''
    deviceBox.hidden = true
    error.textContent = ''
    status.textContent = ''
  }

  toggle.addEventListener('click', () => {
    if (menu.hidden) {
      menu.hidden = false
      toggle.setAttribute('aria-expanded', 'true')
    } else {
      closeMenu()
    }
  })

  copyCode.addEventListener('click', async () => {
    if (!rawCode) return
    try {
      await copySecret(async () => rawCode)
      copyCode.textContent = 'Copied'
      status.textContent = "Device code copied. We'll try to clear it from the clipboard in 1 minute."
    } catch {
      copyCode.textContent = "Couldn't copy"
    }
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copyCode.textContent = 'Copy code' }, 2_000)
  })

  onClick(addDevice, error, async () => {
    const { code: value } = await postJson<{ code: string }>('/api/auth/device-code')
    rawCode = value
    code.textContent = value.match(/.{1,4}/g)!.join('-')
    deviceBox.hidden = false
  })

  connectAi.addEventListener('click', () => {
    closeMenu()
    closeAi?.()
    closeAi = openAiConnect(toggle)
  })

  // Same path as the idle timer, plus forgetting "last active" so a page reload stays locked.
  lockNow.addEventListener('click', () => {
    clearCopiedSecret()
    closeMenu()
    lockApp(onLock)
  })

  onClick(download, error, async () => {
    status.textContent = ''
    const warning = await downloadBackup()
    status.textContent = warning ? `Backup downloaded. ${warning}` : 'Backup downloaded.'
  })

  restore.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    error.textContent = ''
    status.textContent = ''
    if (!file) return
    restore.disabled = true
    readBackupFile(file)
      .then((backup) => sendRestore(backup))
      .then((result) => {
        onRestored(restoreSummary(result))
      })
      .catch((e) => { error.textContent = friendlyError(e) })
      .finally(() => { restore.disabled = false })
  })

  onClick(signOut, error, async () => {
    clearCopiedSecret()
    try {
      await postJson('/api/auth/logout')
    } finally {
      // Even if the server is unreachable, this device must forget its key.
      await clearDeviceKey().catch(() => {})
      forgetActive()
    }
    closeMenu()
    onSignedOut()
  })

  const onDocPointer = (e: PointerEvent) => {
    if (!menu.hidden && !container.contains(e.target as Node)) closeMenu()
  }
  const onDocKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !menu.hidden) {
      closeMenu()
      toggle.focus()
    }
  }
  document.addEventListener('pointerdown', onDocPointer)
  document.addEventListener('keydown', onDocKey)

  return {
    element: container,
    destroy() {
      clearTimeout(copyTimer)
      closeAi?.() // wipes any new code from the page
      document.removeEventListener('pointerdown', onDocPointer)
      document.removeEventListener('keydown', onDocKey)
    },
  }
}
