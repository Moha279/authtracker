import { describe, it, expect } from 'vitest'
import { normalizeProvider, providerKey } from '../../src/shared/providers'

describe('providers', () => {
  it('normalizeProvider trims and collapses spaces, keeping case', () => {
    expect(normalizeProvider('  Open   AI ')).toBe('Open AI')
  })
  it('providerKey ignores case and outer spaces', () => {
    expect(providerKey(' OpenAI ')).toBe(providerKey('openai'))
    expect(providerKey('Open  AI')).toBe('open ai')
  })
})
