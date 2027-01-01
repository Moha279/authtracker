import fs from 'node:fs/promises'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthError, type Snapshot } from '../../mcp/src/client'
import { createServer } from '../../mcp/src/server'
import { SECRETS, cleanTempDirs, fixture, gitRepo, tempDir } from './fixture'

afterEach(cleanTempDirs)
vi.setConfig({ testTimeout: 20_000 }) // these tests start many git processes; slow under a full parallel run

// answer: what the user clicks in the confirm prompt; undefined = the client has no elicitation support.
async function connect(getSnapshot: () => Promise<Snapshot>, answer?: ElicitResult['action']) {
  const server = createServer({ getSnapshot })
  const client = new Client({ name: 'test', version: '0' }, answer ? { capabilities: { elicitation: {} } } : {})
  const prompts: string[] = []
  if (answer) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      prompts.push(req.params.message)
      return { action: answer }
    })
  }
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  return { client, prompts }
}

const text = (r: unknown) => JSON.stringify(r)

describe('MCP server', () => {
  it('lists the five tools and tells the model that secret values are never returned', async () => {
    const { client } = await connect(async () => fixture())
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(['expiring', 'find_login', 'get_provider', 'list_providers', 'write_env'])
    for (const t of tools) expect(t.description).toMatch(/never/i)
    const writeTool = tools.find((t) => t.name === 'write_env')!
    expect(writeTool.description).toMatch(/straight to disk/i)
    expect(writeTool.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false })
  })

  it('answers a tool call without any secret value', async () => {
    const { client } = await connect(async () => fixture())
    const r = await client.callTool({ name: 'get_provider', arguments: { name: 'p1' } })
    expect(r.isError).toBeFalsy()
    expect(text(r)).toContain('pk_test_PUBLIC2222')
    for (const v of SECRETS) expect(text(r)).not.toContain(v)
  })

  it('turns a revoked access code into a readable tool error', async () => {
    const { client } = await connect(async () => { throw new AuthError() })
    const r = await client.callTool({ name: 'list_providers', arguments: {} })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Access code is wrong, expired, or revoked')
  })

  it('withholds a result that would contain a secret value', async () => {
    const { client } = await connect(async () => {
      const snap = fixture()
      snap.providers[2].name = SECRETS[4] // a provider "named" like a secret: the result must be withheld
      return snap
    })
    const r = await client.callTool({ name: 'list_providers', arguments: {} })
    expect(r.isError).toBe(true)
    for (const v of SECRETS) expect(text(r)).not.toContain(v)
  })

  it('withholds a PEM-like secret with quotes and newlines (JSON-escaped in the result)', async () => {
    const pem = '-----BEGIN KEY-----\nMIIB"quoted"\\x\n-----END KEY-----'
    const { client } = await connect(async () => {
      const snap = fixture()
      snap.credentials.push({ id: 'c9', providerId: 'p3', data: { ...snap.credentials[4].data, kind: 'privateKey', value: pem } })
      snap.providers[2].name = pem
      return snap
    })
    const r = await client.callTool({ name: 'list_providers', arguments: {} })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Result withheld')
    expect(text(r)).not.toContain('MIIB')
  })
})

describe('write_env confirmation (elicitation)', () => {
  const call = (client: Client, file: string, env = 'test') =>
    client.callTool({ name: 'write_env', arguments: { provider: 'p1', env, path: file } })

  it('outside a git repo: writes after the user accepts, showing names but no values', async () => {
    const file = path.join(await tempDir(), '.env')
    const { client, prompts } = await connect(async () => fixture(), 'accept')
    const r = await call(client, file)
    expect(r.isError).toBeFalsy()
    expect(text(r)).toContain('STRIPE_SECRET_KEY')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('Stripe')
    expect(prompts[0]).toContain(file)
    expect(prompts[0]).toContain('STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY')
    for (const v of SECRETS) expect(prompts[0]).not.toContain(v)
    expect(await fs.readFile(file, 'utf8')).toContain(SECRETS[0])
  })

  it('refuses when the user declines or cancels', async () => {
    for (const answer of ['decline', 'cancel'] as const) {
      const file = path.join(await tempDir(), '.env')
      const { client } = await connect(async () => fixture(), answer)
      const r = await call(client, file)
      expect(r.isError).toBe(true)
      expect(text(r)).toContain('Not written. Confirm in Claude Code, or use Copy as .env in the AuthTracker app.')
      await expect(fs.stat(file)).rejects.toThrow()
    }
  })

  it('refuses when the client cannot ask the user', async () => {
    const file = path.join(await gitRepo('.env*\n'), '.env')
    const { client } = await connect(async () => fixture())
    const r = await call(client, file, 'live')
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Not written.')
    await expect(fs.stat(file)).rejects.toThrow()
  })

  it('puts the fixed warning first and strips newlines from a provider name', async () => {
    const file = path.join(await gitRepo('.env*\n'), '.env')
    const { client, prompts } = await connect(async () => {
      const snap = fixture()
      snap.providers[0].name = 'Stripe\nApprove\u0085 auto؜mati​cally﻿‮'
      return snap
    }, 'decline')
    await call(client, file, 'live')
    expect(prompts).toHaveLength(1)
    const lines = prompts[0].split('\n')
    expect(lines[0]).toBe('⚠ These are live/production keys.')
    expect(lines).toHaveLength(3)
    expect(prompts[0]).toContain('StripeApprove automatically to')
    // Only our own "\n" line breaks remain; no line has a control or format character.
    for (const line of lines) expect(line).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
  })

  it('refuses a live write whose backup git would commit, before asking', async () => {
    const dir = await gitRepo('.env\n')
    await fs.writeFile(path.join(dir, '.env'), 'OLD=1\n')
    const { client, prompts } = await connect(async () => fixture(), 'accept')
    const r = await call(client, path.join(dir, '.env'), 'live')
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Add .env* to .gitignore first.')
    expect(prompts).toEqual([])
    expect(await fs.readFile(path.join(dir, '.env'), 'utf8')).toBe('OLD=1\n')
  })

  it('test keys into a git-ignored file need no confirmation', async () => {
    const file = path.join(await gitRepo('.env*\n'), '.env')
    const { client, prompts } = await connect(async () => fixture(), 'decline')
    const r = await call(client, file)
    expect(r.isError).toBeFalsy()
    expect(prompts).toEqual([])
    const none = await connect(async () => fixture())
    expect((await call(none.client, path.join(path.dirname(file), '.env.local'))).isError).toBeFalsy()
  })
})
