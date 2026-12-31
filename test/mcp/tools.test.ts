import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expiring, findLogin, getProvider, listProviders, writeEnv, type ConfirmRequest } from '../../mcp/src/tools'
import { SECRETS, cleanTempDirs, fixture, gitRepo, plus, tempDir, today } from './fixture'

afterEach(cleanTempDirs)
vi.setConfig({ testTimeout: 20_000 }) // these tests start many git processes; slow under a full parallel run

// A confirm callback that records what the user would have been asked.
function asker(answer: boolean) {
  const asked: ConfirmRequest[] = []
  return { asked, confirm: async (req: ConfirmRequest) => (asked.push(req), answer) }
}

describe('listProviders', () => {
  it('summarizes each provider', () => {
    const { providers } = listProviders(fixture(), undefined, today)
    expect(providers).toHaveLength(3)
    expect(providers[0]).toEqual({ id: 'p1', name: 'Stripe', org: 'Acme', credentials: 4, envs: ['test', 'live'], loginEmail: 'owner@acme.test', expiring: 0, expired: 0 })
    expect(providers[2]).toMatchObject({ name: 'GitHub', credentials: 3, expiring: 1, expired: 1, loginEmail: null })
  })
  it('filters by a query', () => {
    expect(listProviders(fixture(), 'git', today).providers.map((p) => p.name)).toEqual(['GitHub'])
    expect(listProviders(fixture(), 'side', today).providers.map((p) => p.id)).toEqual(['p2'])
  })
})

describe('getProvider', () => {
  it('shows last 4 for secrets and the full value only for public kinds', () => {
    const r = getProvider(fixture(), 'p1')
    if (!('credentials' in r)) throw new Error('expected a provider')
    const secret = r.credentials.find((c) => c.id === 'c1')!
    expect(secret).toMatchObject({ kind: 'secret', env: 'test', envName: 'STRIPE_SECRET_KEY', usedIn: 'shop', last4: '1111' })
    expect(secret).not.toHaveProperty('value')
    expect(r.credentials.find((c) => c.id === 'c2')).toMatchObject({ kind: 'publishable', value: 'pk_test_PUBLIC2222', last4: '2222' })
    expect(r.credentials.find((c) => c.id === 'c3')).toMatchObject({ oldKeyDeleteBy: plus(3) })
    expect(r.login).toMatchObject({ email: 'owner@acme.test' })
  })
  it('hides last 4 of a very short secret', () => {
    const r = getProvider(fixture(), 'GitHub')
    if (!('credentials' in r)) throw new Error('expected a provider')
    expect(r.credentials.find((c) => c.id === 'c8')!.last4).toBeNull()
  })
  it('returns candidates when a name matches several providers', () => {
    expect(getProvider(fixture(), ' stripe ')).toEqual({
      ambiguous: [{ id: 'p1', name: 'Stripe', org: 'Acme' }, { id: 'p2', name: 'Stripe', org: 'Side' }],
    })
  })
  it('throws a readable error for an unknown provider without repeating the input', () => {
    expect(() => getProvider(fixture(), 'sk_guess_Nope')).toThrow('No provider with that name or id. Use list_providers to see the names.')
  })
})

describe('findLogin', () => {
  it('finds logins by site, email or workspace and names the linked providers', () => {
    const { logins } = findLogin(fixture(), 'acme')
    expect(logins).toEqual([{
      id: 'a1', site: 'Stripe', url: 'https://dashboard.stripe.com', email: 'owner@acme.test', methods: ['google'],
      twoFactor: 'app', recoveryLocation: '1Password', workspace: 'Acme', billing: 'Visa', providers: ['Stripe'],
    }])
    expect(findLogin(fixture(), 'zzz').logins).toEqual([])
  })
})

describe('expiring', () => {
  it('lists expired and expiring credentials and old keys pending deletion', () => {
    const r = expiring(fixture(), 30, today)
    expect(r.credentials).toEqual([
      { provider: 'GitHub', providerId: 'p3', credentialId: 'c5', label: 'CI token', env: 'none', expires: plus(10), daysLeft: 10, status: 'expiring' },
      { provider: 'GitHub', providerId: 'p3', credentialId: 'c6', label: 'Old token', env: 'none', expires: plus(-2), daysLeft: -2, status: 'expired' },
    ])
    expect(r.oldKeys).toEqual([{ provider: 'Stripe', providerId: 'p1', credentialId: 'c3', label: 'Secret key', deleteBy: plus(3) }])
    expect(expiring(fixture(), 5, today).credentials.map((c) => c.credentialId)).toEqual(['c6'])
  })
})

describe('writeEnv', () => {
  it('writes test keys into a git-ignored file without asking, and returns only the names', async () => {
    const file = path.join(await gitRepo('.env*\n'), '.env.local')
    const a = asker(false)
    const r = await writeEnv(fixture(), { provider: 'p1', env: 'test', path: file, mode: 'merge' }, a.confirm)
    expect(a.asked).toEqual([])
    expect(r.written).toEqual(['STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY'])
    expect(r.file).toBe(file)
    expect(r.warnings.join(' ')).toMatch(/1 test credential .*no \.env name/)
    expect(await fs.readFile(file, 'utf8')).toBe(`STRIPE_SECRET_KEY=${SECRETS[0]}\nSTRIPE_PUBLISHABLE_KEY=pk_test_PUBLIC2222\n`)
  })

  it('asks before writing live keys, showing provider, env, file and names (never values)', async () => {
    const file = path.join(await gitRepo('.env*\n'), '.env')
    const yes = asker(true)
    const r = await writeEnv(fixture(), { provider: 'p1', env: 'live', path: file, mode: 'merge' }, yes.confirm)
    expect(yes.asked).toEqual([{ provider: 'Stripe', env: 'live', file, names: ['STRIPE_SECRET_KEY'], reason: 'These are live/production keys.' }])
    expect(r.warnings).toContain('These are live/production keys.')

    const no = asker(false)
    const other = path.join(path.dirname(file), '.env.prod')
    await expect(writeEnv(fixture(), { provider: 'p1', env: 'live', path: other, mode: 'merge' }, no.confirm))
      .rejects.toThrow('Not written. Confirm in Claude Code, or use Copy as .env in the AuthTracker app.')
    await expect(fs.stat(other)).rejects.toThrow()
  })

  it('asks outside a git repo, and refuses without a confirm callback', async () => {
    const file = path.join(await tempDir(), '.env')
    const yes = asker(true)
    await writeEnv(fixture(), { provider: 'p1', env: 'test', path: file, mode: 'merge' }, yes.confirm)
    expect(yes.asked[0].reason).toMatch(/not in a git repository/)
    await expect(writeEnv(fixture(), { provider: 'p1', env: 'test', path: path.join(path.dirname(file), '.env.b'), mode: 'merge' }))
      .rejects.toThrow(/Not written/)
  })

  it('refuses a file git does not ignore, without asking', async () => {
    const file = path.join(await gitRepo('node_modules\n'), '.env')
    const yes = asker(true)
    await expect(writeEnv(fixture(), { provider: 'p1', env: 'test', path: file, mode: 'merge' }, yes.confirm))
      .rejects.toThrow("This .env file isn't ignored by git, so the keys could be committed. Add it to .gitignore first.")
    expect(yes.asked).toEqual([])
  })

  it('refuses an ambiguous provider name and an env with nothing to write', async () => {
    const file = path.join(await gitRepo('.env*\n'), '.env')
    await expect(writeEnv(fixture(), { provider: 'Stripe', env: 'test', path: file, mode: 'merge' })).rejects.toThrow(/p1.*p2/)
    await expect(writeEnv(fixture(), { provider: 'p1', env: 'dev', path: file, mode: 'merge' })).rejects.toThrow(/Nothing to write/)
    await expect(fs.stat(file)).rejects.toThrow()
  })

  it('keeps a credential named __proto__ instead of dropping it', async () => {
    const snap = fixture()
    snap.credentials[0].data.envName = '__proto__'
    const file = path.join(await gitRepo('.env*\n'), '.env')
    const r = await writeEnv(snap, { provider: 'p1', env: 'test', path: file, mode: 'merge' })
    expect(r.written).toEqual(['__proto__', 'STRIPE_PUBLISHABLE_KEY'])
    expect(await fs.readFile(file, 'utf8')).toContain(`__proto__=${SECRETS[0]}`)
  })
})

describe('no secret value ever leaves a tool', () => {
  it('serialized results and errors of every tool contain no secret value', async () => {
    const snap = fixture()
    const dir = await gitRepo('.env*\n')
    const yes = async () => true
    const results: unknown[] = [
      listProviders(snap, undefined, today), listProviders(snap, 'stripe', today),
      getProvider(snap, 'p1'), getProvider(snap, 'p2'), getProvider(snap, 'p3'), getProvider(snap, 'Stripe'), getProvider(snap, 'GitHub'),
      findLogin(snap, ''), findLogin(snap, 'stripe'),
      expiring(snap, 30, today), expiring(snap, 3650, today),
      await writeEnv(snap, { provider: 'p1', env: 'test', path: path.join(dir, '.env'), mode: 'merge' }),
      await writeEnv(snap, { provider: 'p1', env: 'live', path: path.join(dir, '.env'), mode: 'replace' }, yes),
      await writeEnv(snap, { provider: 'p2', env: 'test', path: path.join(dir, '.env.test'), mode: 'merge' }),
      await writeEnv(snap, { provider: 'p2', env: 'test', path: path.join(dir, '.env.test'), mode: 'merge' }),
    ]
    for (const bad of ['Stripe', 'p3', 'nope']) {
      try { await writeEnv(snap, { provider: bad, env: 'none', path: path.join(dir, '.env'), mode: 'merge' }) } catch (e) { results.push((e as Error).message) }
    }
    try { await writeEnv(snap, { provider: 'p1', env: 'live', path: path.join(dir, '.env.x'), mode: 'merge' }) } catch (e) { results.push((e as Error).message) }
    expect(results.length).toBeGreaterThan(17)
    for (const r of results) {
      const text = JSON.stringify(r)
      for (const v of SECRETS) expect(text.includes(v), `${v} leaked in ${text.slice(0, 80)}`).toBe(false)
    }
  })
})
