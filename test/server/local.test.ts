import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import app, { type Env } from '../../src/api/index'
import { openDatabase } from '../../src/server/db'
import { resetOwner } from '../../src/server/resetOwner'
import { createGuardedFetch, ensureSetupSecret, resolveBackupDir, resolveDataDir, resolveOrigin, runDailyBackup } from '../../src/server/runtime'
import { staticFetcher } from '../../src/server/static'
import { createSession, hashToken } from '../../src/api/session'

const db = openDatabase(':memory:')
db.migrate(path.resolve(import.meta.dirname, '../../migrations'))
const env = { DB: db, ASSETS: { fetch: async () => new Response('page') }, SETUP_SECRET: 's', RP_ID: 'localhost', RP_ORIGIN: 'http://localhost:8787' } as unknown as Env
const CIPHER = 'v1.AAAAAAAAAAAAAAAA.c2VjcmV0'
let cookie = ''
const call = (method: string, url: string, body?: unknown, withCookie = true) =>
  app.fetch(new Request(`http://localhost:8787${url}`, {
    method,
    headers: { ...(withCookie ? { cookie } : {}), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env)

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'authtracker-test-'))

beforeAll(async () => { cookie = `session=${await createSession(env.DB)}` })
afterAll(() => {
  db.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('self-hosted server (local SQLite)', () => {
  it('refuses private routes without a session', async () => {
    expect((await call('GET', '/api/keys', undefined, false)).status).toBe(401)
    expect((await call('GET', '/api/accounts', undefined, false)).status).toBe(401)
  })
  it('never lets API answers be cached', async () => {
    expect((await call('GET', '/api/health', undefined, false)).headers.get('cache-control')).toBe('no-store')
  })
  it('stores, lists, edits and deletes an encrypted key', async () => {
    const made = await (await call('POST', '/api/keys', { provider: 'OpenAI', type: 'secret', ciphertext: CIPHER })).json() as { id: string }
    expect(await (await call('GET', '/api/keys')).json()).toHaveLength(1)
    expect((await call('PUT', `/api/keys/${made.id}`, { provider: 'Anthropic' })).status).toBe(200)
    expect((await call('DELETE', `/api/keys/${made.id}`)).status).toBe(200)
    expect((await call('DELETE', `/api/keys/${made.id}`)).status).toBe(404)
  })
  it('rejects plain-text keys (only encrypted ones are accepted)', async () => {
    expect((await call('POST', '/api/keys', { provider: 'OpenAI', type: 'secret', ciphertext: 'sk-live-123' })).status).toBe(400)
  })
  it('applies the v2 migration (providers table exists and its route answers)', async () => {
    expect(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='providers'").first()).toEqual({ name: 'providers' })
    expect((await call('GET', '/api/providers')).status).toBe(200)
  })
  it('sets the vault only once', async () => {
    expect((await call('PUT', '/api/vault', { salt: 'AAAAAAAAAAAAAAAAAAAAAA==', checkValue: CIPHER })).status).toBe(200)
    expect((await call('PUT', '/api/vault', { salt: 'BBBBBBBBBBBBBBBBBBBBBB==', checkValue: CIPHER })).status).toBe(409)
  })
  it('imports accounts in one batch and updates duplicates', async () => {
    const row = { name: 'Netflix', url: 'https://netflix.com', email: 'a@b.c', method: 'google' }
    const first = await (await call('POST', '/api/accounts/import', [row])).json()
    const second = await (await call('POST', '/api/accounts/import', [{ ...row, method: 'email' }])).json()
    expect(first).toEqual({ created: 1, updated: 0 })
    expect(second).toEqual({ created: 0, updated: 1 })
  })
  it('limits sign-in guessing', async () => {
    let last = 0
    for (let i = 0; i < 11; i++) last = (await call('POST', '/api/auth/register/options', { setupSecret: 'wrong' }, false)).status
    expect(last).toBe(429)
  })
  it('resetOwner removes passkeys/sessions/codes/challenges and revokes AI tokens while keeping vault data', async () => {
    const resetDb = openDatabase(':memory:')
    resetDb.migrate(path.resolve(import.meta.dirname, '../../migrations'))
    const resetEnv: Env = { DB: resetDb, ASSETS: { fetch: async () => new Response('page') }, SETUP_SECRET: 's', RP_ID: 'localhost', RP_ORIGIN: 'http://localhost:8787' }
    const now = new Date().toISOString()
    const token = 'atk_reset_owner_test_token'
    await resetDb.prepare('INSERT INTO credentials (id, public_key, counter, created_at) VALUES (?, ?, 0, ?)').bind('cred-1', new Uint8Array([1, 2, 3]), now).run()
    await resetDb.prepare('INSERT INTO sessions (id, expires_at) VALUES (?, ?)').bind('sess-1', now).run()
    await resetDb.prepare('INSERT INTO device_codes (code, expires_at) VALUES (?, ?)').bind('ABCD1234', now).run()
    await resetDb.prepare('INSERT INTO challenges (id, challenge, kind, expires_at) VALUES (?, ?, ?, ?)').bind('ch-1', 'ch-1', 'login', now).run()
    await resetDb.prepare('INSERT INTO vault (id, salt, check_value) VALUES (1, ?, ?)').bind('AAAAAAAAAAAAAAAAAAAAAA==', CIPHER).run()
    await resetDb.prepare('INSERT INTO providers (id, name, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind('p1', 'Stripe', CIPHER, now, now).run()
    await resetDb.prepare('INSERT INTO accounts (id, name, url, email, method, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind('a1', 'GitHub', '', 'a@b.c', 'google', now, now).run()
    await resetDb.prepare('INSERT INTO access_tokens (id, label, token_hash, created_at) VALUES (?, ?, ?, ?)').bind('tok-reset-1', 'Laptop MCP', await hashToken(token), now).run()

    const before = await app.fetch(new Request('http://localhost:8787/api/providers', {
      headers: { authorization: `Bearer ${token}` },
    }), resetEnv)
    expect(before.status).toBe(200)

    await resetOwner(resetDb)

    for (const table of ['credentials', 'sessions', 'device_codes', 'challenges']) {
      expect((await resetDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n, table).toBe(0)
    }
    expect((await resetDb.prepare('SELECT COUNT(*) AS n FROM vault').first<{ n: number }>())?.n).toBe(1)
    expect((await resetDb.prepare('SELECT COUNT(*) AS n FROM providers').first<{ n: number }>())?.n).toBe(1)
    expect((await resetDb.prepare('SELECT COUNT(*) AS n FROM accounts').first<{ n: number }>())?.n).toBe(1)
    const tokRow = await resetDb.prepare('SELECT revoked_at FROM access_tokens WHERE id = ?').bind('tok-reset-1').first<{ revoked_at: string | null }>()
    expect(tokRow?.revoked_at).toBeTruthy()
    const after = await app.fetch(new Request('http://localhost:8787/api/providers', {
      headers: { authorization: `Bearer ${token}` },
    }), resetEnv)
    expect(after.status).toBe(401)
    resetDb.close()
  })
})

describe('local runtime, static server, and backups', () => {
  it('resolves origins without default ports and validates port numbers', () => {
    expect(resolveOrigin('localhost', 8787, false)).toBe('http://localhost:8787')
    expect(resolveOrigin('localhost', 80, false)).toBe('http://localhost')
    expect(resolveOrigin('example.com', 443, true)).toBe('https://example.com')
    expect(resolveOrigin('example.com', 8443, true, 'https://custom.example.com/')).toBe('https://custom.example.com')
    expect(() => resolveOrigin('localhost', 0, false)).toThrow()
    expect(() => resolveOrigin('localhost', 70000, false)).toThrow()
  })

  it('guarded fetch blocks DNS rebinding hosts and malformed URLs', async () => {
    const guarded = createGuardedFetch(app.fetch, env, 'localhost:8787')
    expect((await guarded.fetch(new Request('http://localhost:8787/api/health'))).status).toBe(200)
    expect((await guarded.fetch(new Request('http://127.0.0.1:8787/api/health'))).status).toBe(403)
    expect((await guarded.fetch(new Request('http://evil.com:8787/api/health'))).status).toBe(403)
  })

  it('uses the socket address as the client and ignores a spoofed x-authtracker-client or cf-connecting-ip', async () => {
    const guarded = createGuardedFetch(app.fetch, env, 'localhost:8787')
    const guess = (address: string, spoof: string) =>
      guarded.fetch(
        new Request('http://localhost:8787/api/auth/register/options', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-authtracker-client': spoof, 'cf-connecting-ip': spoof },
          body: JSON.stringify({ setupSecret: 'wrong' }),
        }),
        { incoming: { socket: { remoteAddress: address } } },
      )
    // Attacker at 203.0.113.9 changes the spoofed header every time: still counted as one client.
    for (let i = 0; i < 11; i++) await guess('203.0.113.9', `fake-${i}`)
    expect((await guess('203.0.113.9', 'another')).status).toBe(429)
    expect((await guess('203.0.113.10', 'fake-0')).status).toBe(403)
  })

  it('creates and persists setup secret in dataDir when env secret is absent', () => {
    const dataDir = path.join(tmpRoot, 'secret-data')
    const first = ensureSetupSecret(dataDir)
    const second = ensureSetupSecret(dataDir)
    expect(first.length).toBeGreaterThanOrEqual(20)
    expect(second).toBe(first)
    expect(ensureSetupSecret(dataDir, 'override-secret')).toBe('override-secret')
  })

  it('serves built static files securely with proper cache and 404/403/405 rules', async () => {
    const dist = path.join(tmpRoot, 'dist')
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body>App</body></html>')
    fs.writeFileSync(path.join(dist, 'sw.js'), '// sw')
    fs.writeFileSync(path.join(dist, 'manifest.webmanifest'), '{}')
    fs.writeFileSync(path.join(dist, 'assets', 'index-abc.js'), 'console.log(1)')
    fs.writeFileSync(path.join(dist, '_headers'), '/*\n  Content-Security-Policy: default-src \'self\'; style-src \'self\'\n  X-Frame-Options: DENY\n')

    const assets = staticFetcher(dist)

    const rootRes = await assets.fetch(new Request('http://localhost:8787/'))
    expect(rootRes.status).toBe(200)
    expect(rootRes.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(rootRes.headers.get('cache-control')).toBe('no-cache')
    expect(rootRes.headers.get('content-security-policy')).toBe("default-src 'self'; style-src 'self'")
    expect(rootRes.headers.get('x-frame-options')).toBe('DENY')

    const headRes = await assets.fetch(new Request('http://localhost:8787/', { method: 'HEAD' }))
    expect(headRes.status).toBe(200)
    expect(await headRes.text()).toBe('')

    const jsRes = await assets.fetch(new Request('http://localhost:8787/assets/index-abc.js'))
    expect(jsRes.status).toBe(200)
    expect(jsRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    expect((await assets.fetch(new Request('http://localhost:8787/_headers'))).status).toBe(404)
    expect((await assets.fetch(new Request('http://localhost:8787/_HEADERS'))).status).toBe(404)
    expect((await assets.fetch(new Request('http://localhost:8787/%2e%2e%2fsecret.txt'))).status).toBe(403)
    expect((await assets.fetch(new Request('http://localhost:8787/secret.txt'))).status).toBe(404)
    expect((await assets.fetch(new Request('http://localhost:8787/%ZZ'))).status).toBe(400)
    expect((await assets.fetch(new Request('http://localhost:8787/assets/missing.js'))).status).toBe(404)
    expect((await assets.fetch(new Request('http://localhost:8787/missing.css'))).status).toBe(404)

    const postRes = await assets.fetch(new Request('http://localhost:8787/', { method: 'POST' }))
    expect(postRes.status).toBe(405)
    expect(postRes.headers.get('allow')).toBe('GET, HEAD')

    const spaRes = await assets.fetch(new Request('http://localhost:8787/some/app/route'))
    expect(spaRes.status).toBe(200)
    expect(await spaRes.text()).toContain('App')
  })

  it('performs atomic backupTo and prunes only daily backups past 14 while keeping manual backups', async () => {
    const dataDir = path.join(tmpRoot, 'backup-data')
    const dbPath = path.join(dataDir, 'authtracker.db')
    const fileDb = openDatabase(dbPath)
    fileDb.migrate(path.resolve(import.meta.dirname, '../../migrations'))

    const backupsDir = path.join(dataDir, 'backups')
    fs.mkdirSync(backupsDir, { recursive: true })
    for (let day = 1; day <= 16; day++) {
      const dd = String(day).padStart(2, '0')
      fs.writeFileSync(path.join(backupsDir, `authtracker-2026-10-${dd}.db`), 'old')
    }
    const manualFile = path.join(backupsDir, 'authtracker-manual-2026-10-01T00-00-00-000Z.db')
    fs.writeFileSync(manualFile, 'manual')

    runDailyBackup(fileDb, dataDir, new Date('2026-11-20T10:00:00Z'))
    fileDb.close()

    const files = fs.readdirSync(backupsDir).sort()
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false)
    expect(files).toContain('authtracker-manual-2026-10-01T00-00-00-000Z.db')
    expect(files).toContain('authtracker-2026-11-20.db')
    const dailyFiles = files.filter((f) => /^authtracker-\d{4}-\d{2}-\d{2}\.db$/.test(f))
    expect(dailyFiles).toHaveLength(14)
    expect(dailyFiles).not.toContain('authtracker-2026-10-01.db')

    const restored = openDatabase(path.join(backupsDir, 'authtracker-2026-11-20.db'))
    expect(await restored.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='accounts'").first()).toEqual({ name: 'accounts' })
    restored.close()
  })

  it('keeps local daily backups and mirrors to BACKUP_DIR with install-scoped names', async () => {
    const dataDir = path.join(tmpRoot, 'custom-data')
    const dataDir2 = path.join(tmpRoot, 'custom-data-2')
    const backupDir = path.join(tmpRoot, 'external-backups')
    expect(resolveBackupDir(dataDir)).toBe(path.join(dataDir, 'backups'))
    expect(resolveBackupDir(dataDir, '  ')).toBe(path.join(dataDir, 'backups'))
    expect(resolveBackupDir(dataDir, backupDir)).toBe(path.resolve(backupDir))

    const fileDb1 = openDatabase(path.join(dataDir, 'authtracker.db'))
    fileDb1.migrate(path.resolve(import.meta.dirname, '../../migrations'))
    const saved1 = runDailyBackup(fileDb1, dataDir, new Date('2026-11-21T10:00:00Z'), backupDir)
    fileDb1.close()

    const fileDb2 = openDatabase(path.join(dataDir2, 'authtracker.db'))
    fileDb2.migrate(path.resolve(import.meta.dirname, '../../migrations'))
    const saved2 = runDailyBackup(fileDb2, dataDir2, new Date('2026-11-21T10:00:00Z'), backupDir)
    fileDb2.close()

    expect(saved1).toBe(path.join(dataDir, 'backups', 'authtracker-2026-11-21.db'))
    expect(saved2).toBe(path.join(dataDir2, 'backups', 'authtracker-2026-11-21.db'))
    expect(fs.existsSync(saved1)).toBe(true)
    expect(fs.existsSync(saved2)).toBe(true)

    const mirrored = fs.readdirSync(backupDir).filter((f) => f.endsWith('-2026-11-21.db'))
    expect(mirrored).toHaveLength(2)
    expect(new Set(mirrored).size).toBe(2)
  })

  it('resolves data directory across explicit override, legacy ./data, and OS defaults', () => {
    const freshRoot = path.join(tmpRoot, 'fresh-root')
    const legacyRoot = path.join(tmpRoot, 'legacy-root')
    fs.mkdirSync(path.join(legacyRoot, 'data'), { recursive: true })
    fs.writeFileSync(path.join(legacyRoot, 'data', 'authtracker.db'), 'db')

    const explicit = path.join(tmpRoot, 'explicit-data')
    expect(resolveDataDir(legacyRoot, explicit)).toBe(path.resolve(explicit))
    expect(resolveDataDir(legacyRoot, '   ')).toBe(path.join(legacyRoot, 'data'))

    expect(resolveDataDir(freshRoot, '', { platform: 'win32', homeDir: 'C:\\Users\\demo', localAppData: 'C:\\Local' }))
      .toBe(path.join('C:\\Local', 'AuthTracker'))
    expect(resolveDataDir(freshRoot, '', { platform: 'win32', homeDir: 'C:\\Users\\demo', localAppData: '' }))
      .toBe(path.join('C:\\Users\\demo', 'AppData', 'Local', 'AuthTracker'))
    expect(resolveDataDir(freshRoot, '', { platform: 'darwin', homeDir: '/Users/demo' }))
      .toBe(path.join('/Users/demo', 'Library', 'Application Support', 'AuthTracker'))
    expect(resolveDataDir(freshRoot, '', { platform: 'linux', homeDir: '/home/demo', xdgDataHome: '/xdg' }))
      .toBe(path.join('/xdg', 'authtracker'))
    expect(resolveDataDir(freshRoot, '', { platform: 'linux', homeDir: '/home/demo', xdgDataHome: '' }))
      .toBe(path.join('/home/demo', '.local', 'share', 'authtracker'))
  })

  it('falls back to local backup when BACKUP_DIR fails, isolates pruning by install id, and recovers corrupted install-id.txt', () => {
    const dataDir = path.join(tmpRoot, 'fallback-data')
    const fileDb = openDatabase(path.join(dataDir, 'authtracker.db'))
    fileDb.migrate(path.resolve(import.meta.dirname, '../../migrations'))

    // 1. External BACKUP_DIR pointing at an existing file fails, but local backup still succeeds with a warning.
    const notADir = path.join(tmpRoot, 'not-a-dir')
    fs.writeFileSync(notADir, 'blocker')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const localFile = runDailyBackup(fileDb, dataDir, new Date('2026-11-22T10:00:00Z'), notADir)
      expect(localFile).toBe(path.join(dataDir, 'backups', 'authtracker-2026-11-22.db'))
      expect(fs.existsSync(localFile)).toBe(true)
      expect(warnSpy).toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }

    // 2. Corrupted install-id.txt is replaced with a valid 12-hex-char id.
    const sharedDir = path.join(tmpRoot, 'shared-backups')
    fs.mkdirSync(sharedDir, { recursive: true })
    fs.writeFileSync(path.join(dataDir, 'install-id.txt'), 'bad..id!')
    runDailyBackup(fileDb, dataDir, new Date('2026-11-22T10:00:00Z'), sharedDir)
    const id1 = fs.readFileSync(path.join(dataDir, 'install-id.txt'), 'utf8').trim()
    expect(id1).toMatch(/^[a-f0-9]{12}$/)
    expect(fs.existsSync(path.join(sharedDir, `authtracker-${id1}-2026-11-22.db`))).toBe(true)

    // 3. Install-scoped pruning deletes only install 1's oldest mirrored backup and keeps install 2's untouched.
    const id2 = id1 === '000000000000' ? '111111111111' : '000000000000'
    for (let day = 1; day <= 14; day++) {
      fs.writeFileSync(path.join(sharedDir, `authtracker-${id1}-2026-10-${String(day).padStart(2, '0')}.db`), 'old')
    }
    const otherInstallFile = path.join(sharedDir, `authtracker-${id2}-2026-10-01.db`)
    fs.writeFileSync(otherInstallFile, 'other')

    runDailyBackup(fileDb, dataDir, new Date('2026-11-23T10:00:00Z'), sharedDir)
    fileDb.close()

    const id1Files = fs.readdirSync(sharedDir).filter((f) => new RegExp(`^authtracker-${id1}-\\d{4}-\\d{2}-\\d{2}\\.db$`).test(f)).sort()
    expect(id1Files).toHaveLength(14)
    expect(id1Files).not.toContain(`authtracker-${id1}-2026-10-01.db`)
    expect(id1Files).not.toContain(`authtracker-${id1}-2026-10-02.db`)
    expect(id1Files).toContain(`authtracker-${id1}-2026-11-23.db`)
    expect(fs.existsSync(otherInstallFile)).toBe(true)
  })
})
