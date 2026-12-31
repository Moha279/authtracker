import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { envValue, isEnvName } from '../../src/web/credentials'

// Writes NAME=value lines into a project's .env file. Values go straight to disk, never back to the AI.
// Error messages never repeat the path or other input, so they can't be used to probe for secrets.

const ENV_FILE = /^\.env(\.[A-Za-z0-9_-]+)*$/ // no ":" (Windows alternate data streams) or other odd characters
const COMMITTED_KIND = /^\.env\.(example|sample|template|dist)$/i // these files are usually committed
const ASSIGNMENT = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/

function checkNames(lines: Record<string, string>) {
  for (const name of Object.keys(lines)) if (!isEnvName(name)) throw new Error(`"${name}" is not a valid .env name`)
}

// If a value opens a quote that is not closed on its own line, it runs on: return the row where it ends.
function lastRowOfValue(rows: string[], i: number, rest: string): number {
  const q = rest[0]
  if (q !== '"' && q !== "'" && q !== '`') return i
  const closes = (s: string) => (q === '"' ? /(?<!\\)(?:\\\\)*"/.test(s) : s.includes(q))
  if (closes(rest.slice(1))) return i
  for (let j = i + 1; j < rows.length; j++) if (closes(rows[j])) return j
  return i // never closed: only replace this one row
}

const lineEnding = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n')

// Updates NAME= lines in place, appends new names at the end; every other byte stays as it was.
export function mergeEnv(existing: string, lines: Record<string, string>): string {
  checkNames(lines)
  const eol = lineEnding(existing)
  const rows = existing === '' ? [] : existing.split('\n') // a row may end with \r (CRLF file)
  const done = new Set<string>()
  const out: string[] = []
  for (let i = 0; i < rows.length; i++) {
    const cr = rows[i].endsWith('\r') ? '\r' : ''
    const m = ASSIGNMENT.exec(cr ? rows[i].slice(0, -1) : rows[i])
    if (!m || !Object.hasOwn(lines, m[2])) {
      out.push(rows[i])
      continue
    }
    const last = lastRowOfValue(rows, i, m[3])
    const lastCr = rows[last].endsWith('\r') ? '\r' : ''
    out.push(`${m[1]}${m[2]}=${envValue(lines[m[2]])}${lastCr}`)
    done.add(m[2])
    i = last
  }
  let text = out.join('\n')
  const added = Object.keys(lines).filter((n) => !done.has(n))
  if (added.length > 0 && text !== '' && !text.endsWith('\n')) text += eol
  for (const name of added) text += `${name}=${envValue(lines[name])}${eol}`
  return text
}

// ---- Path checks ----

// Every Unicode control (Cc), format (Cf: bidi, zero-width, BOM…), line- and paragraph-separator character.
// They could fake extra lines or reorder text in the confirm prompt the user reads.
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu // for replace
const HAS_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u // for test: not global, so no lastIndex state

export const stripUnsafe = (text: string): string => text.replace(UNSAFE_CHARS, '')

// Returns the normalized absolute path, or throws. Only plain local drive paths are allowed:
// no network shares (\\host\share), device paths (\\?\, \\.\), root-relative paths (\proj) or streams (file:x).
export function checkEnvPath(p: string, platform: NodeJS.Platform = process.platform): string {
  if (HAS_UNSAFE.test(p)) throw new Error('The path may not contain control or text-direction characters')
  if (p.startsWith('\\\\') || p.startsWith('//')) throw new Error('Network and device paths are not allowed; use a folder on this computer')
  let file: string
  if (platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(p)) throw new Error('The path must be absolute and start with a drive letter, like C:\\code\\app\\.env')
    if (p.indexOf(':', 2) !== -1) throw new Error('The path may not contain ":" after the drive letter')
    file = path.win32.resolve(p)
  } else {
    if (!path.posix.isAbsolute(p)) throw new Error('The path must be absolute (the full path to the .env file)')
    file = path.posix.resolve(p)
  }
  const name = (platform === 'win32' ? path.win32 : path.posix).basename(file)
  if (!ENV_FILE.test(name)) throw new Error('Only a file named .env or .env.<letters/digits> can be written')
  if (COMMITTED_KIND.test(name)) throw new Error('Example/sample/template files are usually committed to git; write real keys to .env or .env.local instead')
  return file
}

// ---- git ----

export type GitStatus = 'ignored' | 'not-ignored' | 'no-repo' | 'unknown'

let gitPath: Promise<string | null> | null = null

// Finds git once, only in absolute PATH folders — never in the target folder or the current folder.
export function findGit(): Promise<string | null> {
  gitPath ??= (async () => {
    const exe = process.platform === 'win32' ? 'git.exe' : 'git'
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
      if (!dir || !path.isAbsolute(dir)) continue
      const full = path.join(dir, exe)
      const stat = await fs.stat(full).catch(() => null)
      if (stat?.isFile()) return full
    }
    return null
  })()
  return gitPath
}

// Asks git whether the file is ignored. The repo is chosen by the AI, so its config may not run anything:
// no fsmonitor, no hooks, no system config, no prompts. execFile = no shell.
export async function gitStatus(file: string): Promise<GitStatus> {
  const git = await findGit()
  if (!git) return 'unknown'
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
  for (const v of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG', 'GIT_CONFIG_GLOBAL']) delete env[v]
  const args = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', '-C', path.dirname(file), 'check-ignore', '-q', '--', path.basename(file)]
  return new Promise((resolve) => {
    execFile(git, args, { env, windowsHide: true, timeout: 10_000 }, (err, _out, stderr) => {
      if (!err) return resolve('ignored')
      const code = (err as { code?: unknown }).code
      if (code === 1) return resolve('not-ignored')
      resolve(code === 128 && /not a git repository/i.test(String(stderr)) ? 'no-repo' : 'unknown')
    })
  })
}

export const NOT_IGNORED = "This .env file isn't ignored by git, so the keys could be committed. Add it to .gitignore first."

// ---- Writing ----

async function lstatOrNull(p: string) {
  try {
    return await fs.lstat(p)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

// Checks the target before anything is asked or written. Throws for a bad path, folder, or a non-regular file.
export async function inspectTarget(filePath: string): Promise<{ file: string; git: GitStatus }> {
  const file = checkEnvPath(filePath)
  const dirStat = await fs.stat(path.dirname(file)).catch(() => null)
  if (!dirStat?.isDirectory()) throw new Error('That folder does not exist')
  // lstat does not follow links: a symlink, junction or folder named .env is refused.
  const current = await lstatOrNull(file)
  if (current && !current.isFile()) throw new Error('The target is not a regular file (a folder or a link); refusing to write it')
  const git = await gitStatus(file)
  // An existing file gets a backup; refuse now (before any confirm prompt) if git would commit that backup.
  if (current && git === 'ignored') await checkBackupIgnored(await freeBackupName(file))
  return { file, git }
}

const BAK_NOT_IGNORED = "The backup of the old .env file wouldn't be ignored by git. Add .env* to .gitignore first."

async function checkBackupIgnored(bak: string): Promise<void> {
  if ((await gitStatus(bak)) === 'not-ignored') throw new Error(BAK_NOT_IGNORED)
}

// A backup name that is not taken yet: <file>.bak first, later ones <file>.bak-<time>. Old backups are never overwritten.
async function freeBackupName(file: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (const bak of [`${file}.bak`, `${file}.bak-${stamp}`, `${file}.bak-${stamp}-${randomUUID().slice(0, 8)}`]) {
    if (!(await lstatOrNull(bak))) return bak
  }
  throw new Error('Could not find a free name for the backup file')
}

async function backup(file: string, git: GitStatus): Promise<void> {
  const bak = await freeBackupName(file)
  if (git === 'ignored') await checkBackupIgnored(bak) // checked again: the name may differ from the one inspected
  await fs.copyFile(file, bak, fs.constants.COPYFILE_EXCL) // EXCL: fails rather than overwrite or follow a link
  await fs.chmod(bak, 0o600).catch(() => {})
}

export async function writeEnvFile(
  filePath: string,
  lines: Record<string, string>,
  mode: 'merge' | 'replace',
): Promise<{ file: string; warnings: string[] }> {
  checkNames(lines)
  const { file, git } = await inspectTarget(filePath)
  if (git === 'not-ignored') throw new Error(NOT_IGNORED)

  const current = await lstatOrNull(file)
  if (current && !current.isFile()) throw new Error('The target is not a regular file (a folder or a link); refusing to write it')
  const existed = current !== null
  const existing = existed ? await fs.readFile(file, 'utf8') : ''
  const eol = lineEnding(existing)
  const text = mode === 'replace'
    ? Object.keys(lines).map((n) => `${n}=${envValue(lines[n])}${eol}`).join('')
    : mergeEnv(existing, lines)

  const warnings: string[] = []
  if (git === 'no-repo') warnings.push('This folder is not in a git repository; make sure the file is never committed or shared.')
  if (git === 'unknown') warnings.push("Can't verify that git ignores this file (git not found or not usable); make sure it is never committed.")
  if (existed && text === existing) return { file, warnings: [...warnings, 'The file already had these values; nothing changed.'] }

  if (existed) await backup(file, git)

  // Write a temp file next to it, then rename: the .env is never left half-written.
  // The name starts with ".env" so the usual `.env*` git-ignore rule covers it too.
  const tmp = path.join(path.dirname(file), `.env.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(tmp, text, { flag: 'wx', mode: 0o600 })
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {}) // never hide the original error
    throw e
  }
  return { file, warnings }
}
