import type { Context } from 'hono'
import { clientKey } from './clientKey'

// Counts failures per key (one key = one client on one endpoint). Only failures are counted, so
// a flood of requests from a stranger can never lock the owner out: the owner has no failures.
// The counts live in memory (per process or Cloudflare isolate), which is good enough as a brake.
// At most `maxKeys` keys are kept; when full, the oldest key is dropped.
export function createFailureLimiter(max: number, windowMs: number, maxKeys = 5000) {
  const entries = new Map<string, { start: number; count: number }>()
  let lastSweep = 0

  // The entry for a key, or undefined when its window has run out.
  function live(key: string, now: number) {
    const entry = entries.get(key)
    if (entry && now - entry.start >= windowMs) {
      entries.delete(key)
      return undefined
    }
    return entry
  }

  return {
    // Seconds to wait before trying again; 0 means go ahead.
    blocked(key: string, now = Date.now()): number {
      const entry = live(key, now)
      if (!entry || entry.count < max) return 0
      return Math.max(1, Math.ceil((windowMs - (now - entry.start)) / 1000))
    },
    fail(key: string, now = Date.now()): void {
      // Drop expired entries at most once per window, never on every call.
      if (now - lastSweep >= windowMs) {
        lastSweep = now
        for (const k of [...entries.keys()]) live(k, now)
      }
      const entry = live(key, now)
      if (entry) {
        entry.count++
        // Refresh insertion order (LRU) so active blocked clients are not evicted early.
        entries.delete(key)
        entries.set(key, entry)
        return
      }
      while (entries.size >= maxKeys) entries.delete(entries.keys().next().value as string) // oldest first
      entries.set(key, { start: now, count: 1 })
    },
    // Take back one counted failure (the attempt turned out fine).
    refund(key: string): void {
      const entry = entries.get(key)
      if (!entry) return
      if (--entry.count <= 0) entries.delete(key)
    },
    reset(key: string): void {
      entries.delete(key)
    },
    size: () => entries.size,
  }
}

// 10 failures per client and endpoint, then 15 minutes of waiting.
export const authFailures = createFailureLimiter(10, 15 * 60_000)

// 30 login challenge requests per client per 5 minutes (prevents unbounded D1 challenge writes).
export const loginOptionsLimiter = createFailureLimiter(30, 5 * 60_000)

// Count every call against a fixed quota limiter (not refunded on success).
export function consumeQuota(
  c: Context,
  endpoint: string,
  limiter: ReturnType<typeof createFailureLimiter>,
): Response | null {
  const key = `${clientKey(c)}:${endpoint}`
  const wait = limiter.blocked(key)
  if (wait) {
    c.header('Retry-After', String(wait))
    return c.json({ error: 'too-many-requests' }, 429)
  }
  limiter.fail(key)
  return null
}

// Call at the very start of a route, before any await. It counts the attempt as a failure right
// away (so parallel requests cannot all slip through the check) and returns a 429 when blocked.
// Call attemptSucceeded() when the attempt turns out fine to take that count back.
export function startAttempt(c: Context, endpoint: string): Response | null {
  const key = `${clientKey(c)}:${endpoint}`
  const wait = authFailures.blocked(key)
  if (wait) {
    c.header('Retry-After', String(wait))
    return c.json({ error: 'too-many-requests' }, 429)
  }
  authFailures.fail(key)
  return null
}

export function attemptSucceeded(c: Context, endpoint: string): void {
  authFailures.refund(`${clientKey(c)}:${endpoint}`)
}

// For routes that only need the check (nothing is counted): 429 when this client is blocked.
export function checkBlocked(c: Context, endpoint: string): Response | null {
  const wait = authFailures.blocked(`${clientKey(c)}:${endpoint}`)
  if (!wait) return null
  c.header('Retry-After', String(wait))
  return c.json({ error: 'too-many-requests' }, 429)
}
