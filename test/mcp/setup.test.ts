import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createVault } from '../../src/web/vault'
import { loadConfig, type SecretStore } from '../../mcp/src/config'
import { addEnvDenyRules, DENY_RULES, mcpAddCommand, runSetup, type SetupIo } from '../../mcp/src/setup'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atk-setup-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('addEnvDenyRules', () => {
  it('keeps other settings, adds 4 rules, writes a .bak', () => {
    const file = path.join(dir, 'settings.json')
    const original = { permissions: { allow: ['Bash(ls)'], deny: ['Read(secret)'] }, hooks: { Stop: [] }, model: 'x' }
    fs.writeFileSync(file, JSON.stringify(original))
    expect(addEnvDenyRules(file).added).toEqual(DENY_RULES)
    const out = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(out.permissions.allow).toEqual(['Bash(ls)'])
    expect(out.permissions.deny).toEqual(['Read(secret)', ...DENY_RULES])
    expect(out.hooks).toEqual({ Stop: [] })
    expect(out.model).toBe('x')
    expect(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8'))).toEqual(original)
  })
  it('adds nothing the second time', () => {
    const file = path.join(dir, 'settings.json')
    addEnvDenyRules(file)
    expect(addEnvDenyRules(file).added).toEqual([])
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).permissions.deny).toEqual(DENY_RULES)
  })
  it('second run does not write and keeps the first backup holding the original', () => {
    const file = path.join(dir, 'settings.json')
    const original = JSON.stringify({ model: 'x' })
    fs.writeFileSync(file, original)
    addEnvDenyRules(file)
    const after = fs.readFileSync(file, 'utf8')
    const mtime = fs.statSync(file).mtimeMs
    expect(addEnvDenyRules(file)).toEqual({ added: [] })
    expect(fs.readFileSync(file, 'utf8')).toBe(after)
    expect(fs.statSync(file).mtimeMs).toBe(mtime)
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe(original)
  })
  it('never overwrites an existing .bak', () => {
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(`${file}.bak`, 'older')
    fs.writeFileSync(file, '{}')
    const r = addEnvDenyRules(file)
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe('older')
    expect(r.backup).toMatch(/\.bak-\d+$/)
    expect(fs.readFileSync(r.backup!, 'utf8')).toBe('{}')
  })
  it('skips a permissions or deny of the wrong type', () => {
    const file = path.join(dir, 'settings.json')
    for (const bad of ['{"permissions":[]}', '{"permissions":{"deny":"x"}}']) {
      fs.writeFileSync(file, bad)
      const r = addEnvDenyRules(file)
      expect(r.added).toEqual([])
      expect(r.skipped).toBeTruthy()
      expect(fs.readFileSync(file, 'utf8')).toBe(bad)
    }
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
  })
  it('creates the file when missing', () => {
    const file = path.join(dir, 'new', 'settings.json')
    addEnvDenyRules(file)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ permissions: { deny: DENY_RULES } })
  })
  it('leaves a file that is not plain JSON untouched', () => {
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, '{ // comment\n}')
    const r = addEnvDenyRules(file)
    expect(r.added).toEqual([])
    expect(r.skipped).toMatch(/not plain JSON/)
    expect(fs.readFileSync(file, 'utf8')).toBe('{ // comment\n}')
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
  })
})

function memoryStore(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return { map, get: (a) => map.get(a) ?? null, set: (a, v) => void map.set(a, v), delete: (a) => void map.delete(a) }
}

function fakeIo(answers: string[], secrets: string[]) {
  const out: string[] = []
  const io: SetupIo = {
    ask: async () => answers.shift() ?? '',
    askSecret: async () => secrets.shift() ?? '',
    print: (t) => void out.push(t),
  }
  return { io, out }
}

describe('runSetup', () => {
  async function setup(status = 200) {
    const v = await createVault('right-password')
    const fetchFn = (async (u: string | URL | Request) => {
      expect(String(u)).toBe('https://t.example.dev/api/vault')
      return status === 200 ? Response.json({ salt: v.salt, checkValue: v.checkValue }) : new Response('no', { status })
    }) as typeof fetch
    const store = memoryStore()
    const settingsPath = path.join(dir, 'settings.json')
    return { store, settingsPath, deps: { fetch: fetchFn, store, settingsPath, indexPath: 'C:\\x\\mcp\\src\\index.ts', repoDir: 'C:\\x' } }
  }

  it('saves config, adds deny rules and prints the add command, never the secrets', async () => {
    const { deps, store, settingsPath } = await setup()
    const { io, out } = fakeIo(['https://t.example.dev', ''], ['atk_abc123', 'wrong', 'right-password'])
    expect(await runSetup(io, deps)).toBe(true)
    expect([...store.map.keys()].sort()).toEqual(['token', 'url', 'vault-key'])
    expect(await loadConfig(store)).not.toBeNull()
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).permissions.deny).toEqual(DENY_RULES)
    const text = out.join('\n')
    expect(text).toContain('claude mcp add authtracker -- node "C:/x/node_modules/tsx/dist/cli.mjs" "C:/x/mcp/src/index.ts"')
    expect(text).toContain('Wrong vault password')
    expect(text).not.toContain('atk_abc123')
    expect(text).not.toContain('right-password')
    expect(text).not.toContain(store.map.get('vault-key')!)
  })
  it('answering n skips the .env block', async () => {
    const { deps, settingsPath } = await setup()
    const { io } = fakeIo(['https://t.example.dev', 'n'], ['atk_abc123', 'right-password'])
    expect(await runSetup(io, deps)).toBe(true)
    expect(fs.existsSync(settingsPath)).toBe(false)
  })
  it('a revoked code says so and saves nothing', async () => {
    const { deps, store } = await setup(401)
    const { io, out } = fakeIo(['https://t.example.dev'], ['atk_abc123'])
    expect(await runSetup(io, deps)).toBe(false)
    expect(out.join('\n')).toContain('That code is wrong, expired, or revoked')
    expect(store.map.size).toBe(0)
  })
  it('handles expired tokens and 429 rate limiting with clear guidance', async () => {
    const { deps, store } = await setup(401)
    deps.fetch = (async () => new Response(JSON.stringify({ error: 'token-expired' }), { status: 401 })) as typeof fetch
    const exp = fakeIo(['https://t.example.dev'], ['atk_abc123'])
    expect(await runSetup(exp.io, deps)).toBe(false)
    expect(exp.out.join('\n')).toContain('That code has expired')
    expect(store.map.size).toBe(0)

    deps.fetch = (async () => new Response(JSON.stringify({ error: 'too-many-requests' }), { status: 429, headers: { 'retry-after': '30' } })) as typeof fetch
    const lim = fakeIo(['https://t.example.dev'], ['atk_abc123'])
    expect(await runSetup(lim.io, deps)).toBe(false)
    expect(lim.out.join('\n')).toContain('rate-limiting')
    expect(lim.out.join('\n')).toContain('30s')
  })
  it('gives up after 3 wrong passwords and saves nothing', async () => {
    const { deps, store } = await setup()
    const { io } = fakeIo(['https://t.example.dev'], ['atk_abc123', 'a', 'b', 'c'])
    expect(await runSetup(io, deps)).toBe(false)
    expect(store.map.size).toBe(0)
  })
  it('refuses plain http to another host', async () => {
    const { deps } = await setup()
    const { io, out } = fakeIo(['http://example.com'], [])
    expect(await runSetup(io, deps)).toBe(false)
    expect(out.join('\n')).toContain('https')
  })
  it('defaults blank URL to http://localhost:8787 and explains local CA TLS errors', async () => {
    const { deps, store } = await setup()
    const v = await createVault('right-password')
    deps.fetch = (async (u: string | URL | Request) => {
      expect(String(u)).toBe('http://localhost:8787/api/vault')
      return Response.json({ salt: v.salt, checkValue: v.checkValue })
    }) as typeof fetch
    const ok = fakeIo(['', 'n'], ['atk_abc123', 'right-password'])
    expect(await runSetup(ok.io, deps)).toBe(true)
    expect(store.map.get('url')).toBe('http://localhost:8787')

    deps.fetch = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } })
    }) as typeof fetch
    const tls = fakeIo(['https://my-pc.local:8787'], ['atk_abc123'])
    expect(await runSetup(tls.io, deps)).toBe(false)
    expect(tls.out.join('\n')).toContain('NODE_EXTRA_CA_CERTS')
  })
})

describe('mcpAddCommand', () => {
  it('quotes the path, uses forward slashes, and includes NODE_EXTRA_CA_CERTS when set', () => {
    expect(mcpAddCommand('C:\\a b', 'C:\\a b\\mcp\\src\\index.ts')).toBe('claude mcp add authtracker -- node "C:/a b/node_modules/tsx/dist/cli.mjs" "C:/a b/mcp/src/index.ts"')
    expect(mcpAddCommand('C:\\a b', 'C:\\a b\\mcp\\src\\index.ts', 'C:\\certs\\rootCA.pem')).toBe(
      'claude mcp add -e "NODE_EXTRA_CA_CERTS=C:/certs/rootCA.pem" authtracker -- node "C:/a b/node_modules/tsx/dist/cli.mjs" "C:/a b/mcp/src/index.ts"',
    )
  })
})
