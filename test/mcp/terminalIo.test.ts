import { describe, expect, it, vi } from 'vitest'

// Capture how the setup creates its line reader, without a real terminal.
const created: Record<string, unknown>[] = []
vi.mock('node:readline', () => ({
  default: {
    createInterface: (opts: Record<string, unknown>) => {
      created.push(opts)
      return { question: (_q: string, cb: (a: string) => void) => cb('https://example.dev'), close: () => {} }
    },
  },
}))

const { terminalIo } = await import('../../mcp/src/setup')

describe('terminalIo', () => {
  it('asks normal questions without line redrawing, so long prompts do not garble in narrow terminals', async () => {
    const answer = await terminalIo().ask('AuthTracker address (for example https://authtracker.example.dev): ')
    expect(answer).toBe('https://example.dev')
    expect(created.at(-1)).toMatchObject({ terminal: false })
  })
})
