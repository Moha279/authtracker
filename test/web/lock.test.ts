import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCK_AFTER_MS, forgetActive, isLockedNow, lockNow, markActive, remainingLockMs, shouldLock } from '../../src/web/lock'

describe('shouldLock', () => {
  it('does not lock at 299,999 ms', () => {
    expect(shouldLock(0, 299_999)).toBe(false)
  })
  it('locks at 300,001 ms', () => {
    expect(shouldLock(0, 300_001)).toBe(true)
  })
})

describe('localStorage lock helpers', () => {
  const originalStorage = globalThis.localStorage
  const store = new Map<string, string>()

  beforeEach(() => {
    store.clear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'))
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: originalStorage })
  })

  it('tracks remainingLockMs across markActive, time passing, and forgetActive', () => {
    expect(isLockedNow()).toBe(true)
    expect(remainingLockMs()).toBe(0)

    markActive()
    expect(isLockedNow()).toBe(false)
    expect(remainingLockMs()).toBe(LOCK_AFTER_MS)

    vi.advanceTimersByTime(60_000)
    expect(isLockedNow()).toBe(false)
    expect(remainingLockMs()).toBe(LOCK_AFTER_MS - 60_000)

    vi.advanceTimersByTime(LOCK_AFTER_MS)
    expect(isLockedNow()).toBe(true)
    expect(remainingLockMs()).toBe(0)

    markActive()
    expect(isLockedNow()).toBe(false)
    forgetActive()
    expect(isLockedNow()).toBe(true)
    expect(remainingLockMs()).toBe(0)
  })

  it('lockNow locks, calls onLock, and stays locked after a reload', () => {
    markActive()
    let locked = 0
    lockNow(() => { locked++ })
    expect(locked).toBe(1)
    expect(isLockedNow()).toBe(true) // a reload reads the same storage
  })
})
