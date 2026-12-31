import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkEnvPath, gitStatus, mergeEnv, stripUnsafe, writeEnvFile } from '../../mcp/src/envFile'
import { cleanTempDirs, gitRepo, tempDir } from './fixture'

afterEach(cleanTempDirs)
vi.setConfig({ testTimeout: 20_000 }) // these tests start many git processes; slow under a full parallel run

describe('mergeEnv', () => {
  it('keeps comments, quoting, blank lines and CRLF; updates in place; appends new names', () => {
    const before = '# comment\r\nQUOTED="a b"\r\n\r\nSTRIPE_SECRET_KEY=sk_test_old\r\nOTHER=1\r\n'
    const after = mergeEnv(before, { STRIPE_SECRET_KEY: 'sk_test_new', NEW_NAME: 'x y' })
    expect(after).toBe("# comment\r\nQUOTED=\"a b\"\r\n\r\nSTRIPE_SECRET_KEY=sk_test_new\r\nOTHER=1\r\nNEW_NAME='x y'\r\n")
  })

  it('keeps LF files LF and adds a missing final newline before appending', () => {
    expect(mergeEnv('A=1\nB=2', { C: '3' })).toBe('A=1\nB=2\nC=3\n')
    expect(mergeEnv('', { C: '3' })).toBe('C=3\n')
  })

  it('updates export lines and lines with spaces around =, and drops an old multi-line value', () => {
    const before = 'export A=old\nB = old\nPEM="-----BEGIN\nabc\n-----END"\nKEEP=1\n'
    expect(mergeEnv(before, { A: 'n1', B: 'n2', PEM: 'line1\nline2' })).toBe(
      "export A=n1\nB=n2\nPEM='line1\nline2'\nKEEP=1\n",
    )
  })

  it('does not touch a name that only starts the same way or is commented out', () => {
    expect(mergeEnv('# A=1\nAB=2\n', { A: 'x' })).toBe('# A=1\nAB=2\nA=x\n')
  })

  it('handles escaped backslashes and escaped quotes in double-quoted values', () => {
    expect(mergeEnv('KEY="abc\\\\"\nKEEP=1\n', { KEY: 'new' })).toBe('KEY=new\nKEEP=1\n')
    expect(mergeEnv('KEY="a\\"b\nc"\nKEEP=1\n', { KEY: 'new' })).toBe('KEY=new\nKEEP=1\n')
  })
})

describe('checkEnvPath', () => {
  it('refuses a file that is not .env*, relative and root-relative paths', () => {
    expect(() => checkEnvPath('C:\\tmp\\notes.txt', 'win32')).toThrow(/\.env/)
    expect(() => checkEnvPath('.env', 'win32')).toThrow(/absolute/)
    expect(() => checkEnvPath('\\proj\\.env', 'win32')).toThrow(/absolute/)
    expect(() => checkEnvPath('/proj/.env', 'win32')).toThrow(/absolute/)
    expect(() => checkEnvPath('C:\\code\\.env.example', 'win32')).toThrow(/committed/)
  })
  it('refuses network shares and device paths', () => {
    for (const p of ['\\\\host\\share\\.env', '\\\\?\\C:\\code\\.env', '\\\\.\\C:\\code\\.env', '//host/share/.env']) {
      expect(() => checkEnvPath(p, 'win32'), p).toThrow(/Network and device paths/)
    }
    expect(() => checkEnvPath('//host/share/.env', 'linux')).toThrow(/Network and device paths/)
  })
  it('refuses alternate data streams and odd file names', () => {
    expect(() => checkEnvPath('C:\\code\\.env.x:hidden', 'win32')).toThrow(/":"/)
    expect(() => checkEnvPath('/srv/app/.env.x:hidden', 'linux')).toThrow(/\.env/)
    expect(() => checkEnvPath('C:\\code\\.env.local$', 'win32')).toThrow(/\.env/)
  })
  it('refuses control, line-separator and text-direction characters anywhere in the path', () => {
    const more = ['\u0085', '\u061c', '\u200b', '\u200c', '\u200d', '\ufeff', '\u00ad']
    for (const bad of ['\n', '\r', '\x00', '\x1b', '\x7f', '\u2028', '\u2029', '\u202e', '\u2066', '\u200f', ...more]) {
      expect(() => checkEnvPath(`C:\\code${bad}x\\.env`, 'win32'), JSON.stringify(bad)).toThrow(/control or text-direction/)
    }
    expect(() => checkEnvPath('/srv/app\n/.env', 'linux')).toThrow(/control or text-direction/)
  })

  it('stripUnsafe removes every control and format character, and nothing else', () => {
    expect(stripUnsafe('a\u0085b؜c​d‍e﻿f‮g\nh')).toBe('abcdefgh')
    expect(stripUnsafe('Stripe Ünïcødé 名前')).toBe('Stripe Ünïcødé 名前')
    expect(stripUnsafe('x​y')).toBe('xy') // twice in a row: no lastIndex surprises
    expect(stripUnsafe('x​y')).toBe('xy')
  })

  it('accepts plain local paths and never repeats the path in an error', () => {
    expect(checkEnvPath('C:/code/app/.env.local', 'win32')).toBe('C:\\code\\app\\.env.local')
    expect(checkEnvPath('/srv/app/.env', 'linux')).toBe('/srv/app/.env')
    try { checkEnvPath('C:\\sk_guess_1234\\notes.txt', 'win32') } catch (e) { expect((e as Error).message).not.toContain('sk_guess') }
  })
})

describe('writeEnvFile', () => {
  it('refuses a directory and a missing folder, without echoing the path', async () => {
    const dir = await tempDir()
    await fs.mkdir(path.join(dir, '.env'))
    await expect(writeEnvFile(path.join(dir, '.env'), { A: '1' }, 'merge')).rejects.toThrow(/not a regular file/)
    const err: Error = await writeEnvFile(path.join(dir, 'secret_guess', '.env'), { A: '1' }, 'merge').then(
      () => new Error('expected a refusal'),
      (e: Error) => e,
    )
    expect(err.message).toMatch(/folder/)
    expect(err.message).not.toContain('secret_guess')
  })

  it('refuses a symlink', async () => {
    const dir = await tempDir()
    await fs.writeFile(path.join(dir, 'target.txt'), 'X=1\n')
    await fs.mkdir(path.join(dir, 'folder'))
    try {
      await fs.symlink(path.join(dir, 'target.txt'), path.join(dir, '.env'), 'file')
    } catch {
      // Windows without symlink rights: a junction (a folder link) needs no rights and is a link too.
      await fs.symlink(path.join(dir, 'folder'), path.join(dir, '.env'), 'junction')
    }
    expect((await fs.lstat(path.join(dir, '.env'))).isSymbolicLink()).toBe(true)
    await expect(writeEnvFile(path.join(dir, '.env'), { A: '1' }, 'merge')).rejects.toThrow(/not a regular file/)
    expect(await fs.readFile(path.join(dir, 'target.txt'), 'utf8')).toBe('X=1\n')
    expect(await fs.readdir(path.join(dir, 'folder'))).toEqual([])
  })

  it('merges into an existing file and keeps a .bak copy of the old one', async () => {
    const dir = await tempDir()
    const file = path.join(dir, '.env.local')
    await fs.writeFile(file, '# mine\nA=old\n')
    const res = await writeEnvFile(file, { A: 'new', B: 'b' }, 'merge')
    expect(res.file).toBe(file)
    expect(await fs.readFile(file, 'utf8')).toBe('# mine\nA=new\nB=b\n')
    expect(await fs.readFile(file + '.bak', 'utf8')).toBe('# mine\nA=old\n')
    expect((await fs.readdir(dir)).sort()).toEqual(['.env.local', '.env.local.bak'])
  })

  it('writes through a .env.<id>.tmp file that git-ignore rules for .env* cover, and leaves none behind', async () => {
    const dir = await tempDir()
    const file = path.join(dir, '.env.local')
    const seen: string[] = []
    const realWrite = fs.writeFile
    const spy = vi.spyOn(fs, 'writeFile').mockImplementation(((p: string, ...rest: unknown[]) => {
      seen.push(path.basename(String(p)))
      return (realWrite as (...a: unknown[]) => Promise<void>)(p, ...rest)
    }) as typeof fs.writeFile)
    try {
      await writeEnvFile(file, { A: '1' }, 'merge')
    } finally {
      spy.mockRestore()
    }
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatch(/^\.env\.[0-9a-f-]{36}\.tmp$/)
    expect(await fs.readdir(dir)).toEqual(['.env.local'])
  })

  it('removes the temp file when the rename fails', async () => {
    const dir = await tempDir()
    const file = path.join(dir, '.env')
    const spy = vi.spyOn(fs, 'rename').mockRejectedValue(new Error('disk says no'))
    try {
      await expect(writeEnvFile(file, { A: '1' }, 'merge')).rejects.toThrow('disk says no')
    } finally {
      spy.mockRestore()
    }
    expect(await fs.readdir(dir)).toEqual([])
  })

  it('replace mode writes only the given lines', async () => {
    const dir = await tempDir()
    const file = path.join(dir, '.env')
    await fs.writeFile(file, 'OLD=1\r\n')
    await writeEnvFile(file, { A: '1' }, 'replace')
    expect(await fs.readFile(file, 'utf8')).toBe('A=1\r\n')
  })

  it('never overwrites a backup: replacing twice keeps the original in .bak', async () => {
    const dir = await tempDir()
    const file = path.join(dir, '.env')
    await fs.writeFile(file, 'ORIGINAL=1\n')
    await writeEnvFile(file, { A: '1' }, 'replace')
    await writeEnvFile(file, { B: '2' }, 'replace')
    expect(await fs.readFile(file + '.bak', 'utf8')).toBe('ORIGINAL=1\n')
    const later = (await fs.readdir(dir)).filter((n) => n.startsWith('.env.bak-'))
    expect(later).toHaveLength(1)
    expect(await fs.readFile(path.join(dir, later[0]), 'utf8')).toBe('A=1\n')
  })

  it('does nothing (no write, no new backup) when the file already has these values', async () => {
    const dir = await tempDir()
    const file = path.join(dir, '.env')
    await fs.writeFile(file, 'A=1\n')
    const r = await writeEnvFile(file, { A: '1' }, 'merge')
    expect(r.warnings.join(' ')).toMatch(/nothing changed/)
    expect(await fs.readdir(dir)).toEqual(['.env'])
  })

  it('refuses a file git would commit, and a backup git would commit', async () => {
    const open = await gitRepo('node_modules\n')
    await expect(writeEnvFile(path.join(open, '.env'), { A: '1' }, 'merge')).rejects.toThrow(/isn't ignored by git/)
    await expect(fs.stat(path.join(open, '.env'))).rejects.toThrow()

    const onlyEnv = await gitRepo('.env\n')
    await fs.writeFile(path.join(onlyEnv, '.env'), 'A=old\n')
    await expect(writeEnvFile(path.join(onlyEnv, '.env'), { A: '1' }, 'merge')).rejects.toThrow(/backup/)
    expect(await fs.readFile(path.join(onlyEnv, '.env'), 'utf8')).toBe('A=old\n')
  })

  it('writes without warnings when git ignores the file, and warns outside a repo', async () => {
    const safe = await gitRepo('.env*\n')
    await fs.writeFile(path.join(safe, '.env'), 'A=old\n')
    expect((await writeEnvFile(path.join(safe, '.env'), { A: '1' }, 'merge')).warnings).toEqual([])

    const notRepo = await tempDir()
    const r = await writeEnvFile(path.join(notRepo, '.env'), { A: '1' }, 'merge')
    expect(r.warnings.join(' ')).toMatch(/not in a git repository/)
  })
})

describe('gitStatus', () => {
  it('tells ignored, not ignored and no repo apart', async () => {
    expect(await gitStatus(path.join(await gitRepo('.env*\n'), '.env'))).toBe('ignored')
    expect(await gitStatus(path.join(await gitRepo('x\n'), '.env'))).toBe('not-ignored')
    expect(await gitStatus(path.join(await tempDir(), '.env'))).toBe('no-repo')
  })
})
