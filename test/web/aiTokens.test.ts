import { describe, expect, it } from 'vitest'
import { createdText, defaultLabel, newestFirst, revokeQuestion, usedText, type AccessToken } from '../../src/web/aiTokens'

const t = (over: Partial<AccessToken>): AccessToken => ({ id: 'a', label: 'L', createdAt: '2026-11-01T10:00:00.000Z', lastUsedAt: null, revokedAt: null, ...over })

describe('aiTokens helpers', () => {
  it('describes use', () => {
    expect(usedText(t({}))).toBe('Never used')
    expect(usedText(t({ lastUsedAt: '2026-11-20T10:00:00.000Z' }))).toBe('Last used 20 Nov 2026')
    expect(usedText(t({ lastUsedAt: '2026-11-20T10:00:00.000Z', revokedAt: '2026-11-22T10:00:00.000Z' }))).toBe('Revoked 22 Nov 2026')
    expect(createdText(t({}))).toBe('Created 1 Nov 2026')
  })
  it('sorts newest first', () => {
    const list = newestFirst([t({ id: '1', createdAt: '2026-01-01T00:00:00Z' }), t({ id: '2', createdAt: '2026-03-01T00:00:00Z' })])
    expect(list.map((x) => x.id)).toEqual(['2', '1'])
  })
  it('writes labels', () => {
    expect(defaultLabel('Windows')).toBe('Claude Code on Windows')
    expect(defaultLabel(' ')).toBe('Claude Code on this computer')
    expect(revokeQuestion('Mine')).toBe('Revoke Mine? AI tools using it stop working at once.')
  })
})
