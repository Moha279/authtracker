import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('copySecret clipboard retry', () => {
  it('retries clearing on focus when the 60s clear fails while unfocused', async () => {
    vi.useFakeTimers()
    const winTarget = new EventTarget()
    const docTarget = new EventTarget() as EventTarget & { visibilityState: string }
    docTarget.visibilityState = 'visible'

    const writes: string[] = []
    let failEmptyWrite = true
    const clipboard = {
      writeText: vi.fn(async (text: string) => {
        if (text === '' && failEmptyWrite) throw new Error('Document is not focused')
        writes.push(text)
      }),
    }

    vi.stubGlobal('window', winTarget)
    vi.stubGlobal('document', docTarget)
    vi.stubGlobal('navigator', { clipboard })
    vi.stubGlobal('ClipboardItem', undefined)

    const { copySecret, clearCopiedSecret } = await import('../../src/web/clipboard')
    await copySecret(async () => 'atk_secret_demo')
    expect(writes).toEqual(['atk_secret_demo'])

    await vi.advanceTimersByTimeAsync(60_000)
    expect(writes).toEqual(['atk_secret_demo'])

    failEmptyWrite = false
    winTarget.dispatchEvent(new Event('focus'))
    await Promise.resolve()
    expect(writes).toEqual(['atk_secret_demo', ''])

    // Once cleared, Lock/Sign out does not write again.
    clearCopiedSecret()
    await Promise.resolve()
    expect(writes).toEqual(['atk_secret_demo', ''])
  })
})
