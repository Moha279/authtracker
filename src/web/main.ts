import './styles.css'
import { api, setUnauthenticatedHandler } from './api'
import { h } from './dom'
import { friendlyError } from './errors'
import { isLockedNow, markActive } from './lock'
import { migrateV1Keys } from './migrate'
import { setupScreen, showAuthCard, unlockScreen } from './screens/setup'
import { settingsMenu } from './screens/settings'
import { createVaultScreen, enterVaultScreen, type VaultInfo } from './screens/vault'
import { mountTabs } from './tabs'
import { clearDeviceKey, loadDeviceKey, verifyDeviceKey } from './vault'

const app = document.getElementById('app')!
let ready = false // true while the tabs are on screen
let cleanup: (() => void) | null = null
let lastMarkedAt = 0
let currentKey: CryptoKey | null = null
let migrated = false // v1 keys moved to the new layout during this visit

function resetScreen() {
  cleanup?.()
  cleanup = null
}

// Move v1 keys into providers, once after unlock. Never blocks the app: on failure, a small banner.
async function migrationBanner(key: CryptoKey): Promise<HTMLElement | null> {
  if (migrated) return null
  try {
    const { moved, skipped } = await migrateV1Keys(key)
    migrated = true
    const keys = (n: number) => `${n} key${n === 1 ? '' : 's'}`
    const parts: string[] = []
    if (moved > 0) parts.push(`Moved ${keys(moved)} to the new layout.`)
    if (skipped > 0) parts.push(`${keys(skipped)} could not be moved and ${skipped === 1 ? 'was' : 'were'} kept as they were.`)
    return parts.length ? h('p', { class: 'banner', role: 'status' }, parts.join(' ')) : null
  } catch {
    return h('p', { class: 'banner error', role: 'alert' }, "Your old keys couldn't be moved to the new layout yet. They are safe; we'll try again next time you unlock.")
  }
}

// Screen 5: the app itself.
async function showTabs(key: CryptoKey, notice?: string) {
  currentKey = key
  const banner = notice ? h('p', { class: 'banner', role: 'status' }, notice) : await migrationBanner(key)
  resetScreen()
  lastMarkedAt = Date.now()
  markActive()
  ready = true
  const content = h('main')
  const tabs = mountTabs(content, key)
  const settings = settingsMenu(showUnlock, showUnlock, (summary) => { if (ready && currentKey) void showTabs(currentKey, summary) })
  const header = h('header', { class: 'top' }, h('h1', {}, 'AuthTracker'), tabs.tablist, settings.element)
  app.replaceChildren(header, ...(banner ? [banner] : []), content)
  cleanup = () => {
    settings.destroy()
    tabs.destroy()
  }
}

function showUnlock() {
  ready = false
  currentKey = null
  for (const el of app.querySelectorAll<HTMLInputElement>('.secret-input, input[type="password"], input[data-secret]')) {
    el.value = ''
  }
  resetScreen()
  unlockScreen(app, afterSignIn)
}

// Signed in: find out whether the vault exists and whether this device already has its key.
async function afterSignIn() {
  lastMarkedAt = Date.now()
  markActive()
  const vault = await api<VaultInfo | null>('/api/vault')
  if (!vault) {
    resetScreen()
    return createVaultScreen(app, showTabs)
  }
  const key = await loadDeviceKey().catch(() => null)
  if (key) {
    if (await verifyDeviceKey(key, vault.checkValue)) return showTabs(key)
    await clearDeviceKey().catch(() => {})
  }
  resetScreen()
  enterVaultScreen(app, vault, showTabs)
}

function showFailure(e: unknown) {
  resetScreen()
  const retry = h('button', { type: 'button', class: 'primary' }, 'Try again')
  retry.addEventListener('click', () => void start())
  showAuthCard(app, 'lock', 'AuthTracker', h('p', { class: 'error', role: 'alert' }, friendlyError(e)), retry)
}

async function start() {
  if (!window.isSecureContext || !globalThis.crypto?.subtle) {
    resetScreen()
    showAuthCard(
      app,
      'lock',
      'AuthTracker',
      h('p', { class: 'error', role: 'alert' }, 'AuthTracker requires HTTPS (or http://localhost) for passkeys and encryption.'),
    )
    return
  }
  try {
    const status = await api<{ ownerExists: boolean; signedIn: boolean }>('/api/auth/status')
    if (!status.ownerExists) {
      resetScreen()
      return setupScreen(app, afterSignIn)
    }
    if (!status.signedIn || isLockedNow()) return showUnlock()
    await afterSignIn()
  } catch (e) {
    showFailure(e)
  }
}

setUnauthenticatedHandler(showUnlock)

// Track that the person is here; lock again if they were away too long (or idle).
for (const type of ['pointerdown', 'keydown', 'touchstart']) {
  window.addEventListener(type, () => {
    if (!ready) return
    if (isLockedNow()) {
      showUnlock()
      return
    }
    const now = Date.now()
    if (now - lastMarkedAt >= 5_000) {
      lastMarkedAt = now
      markActive()
    }
  }, { passive: true })
}
document.addEventListener('visibilitychange', () => {
  if (!ready) return
  if (document.visibilityState === 'hidden') {
    if (!isLockedNow()) {
      lastMarkedAt = Date.now()
      markActive()
    }
  } else if (isLockedNow()) {
    showUnlock()
  }
})
window.addEventListener('focus', () => {
  if (ready && isLockedNow()) showUnlock()
})
setInterval(() => {
  if (ready && isLockedNow()) showUnlock()
}, 15_000)

void start()

// Make the app installable and available offline (built app only; `npm run build` + `npm run dev` registers it too, which is fine).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
