// App lock: ask for the passkey again after more than 5 minutes away.
export const LOCK_AFTER_MS = 300_000
const KEY = 'authtracker.lastActive'

export function shouldLock(lastActiveMs: number, nowMs: number): boolean {
  return nowMs - lastActiveMs > LOCK_AFTER_MS
}

// Remember "the user was here just now". Storage can fail (private mode), so never throw.
export function markActive(): void {
  try {
    localStorage.setItem(KEY, String(Date.now()))
  } catch {
    // Nothing to do: the next check will simply lock.
  }
}

export function forgetActive(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // ignore
  }
}

// "Lock now": forget the last activity first, so a page reload stays locked too, then lock.
export function lockNow(onLock: () => void): void {
  forgetActive()
  onLock()
}

// Never seen (or unreadable) counts as "long ago", so the app locks.
export function isLockedNow(): boolean {
  let last = 0
  try {
    last = Number(localStorage.getItem(KEY)) || 0
  } catch {
    // ignore
  }
  return shouldLock(last, Date.now())
}

export function remainingLockMs(nowMs = Date.now()): number {
  let last = 0
  try {
    last = Number(localStorage.getItem(KEY)) || 0
  } catch {
    return 0
  }
  if (!last || shouldLock(last, nowMs)) return 0
  return Math.min(LOCK_AFTER_MS, Math.max(0, LOCK_AFTER_MS - (nowMs - last)))
}
