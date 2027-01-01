import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { verifyDeviceKey } from '../../src/web/vault'
import { checkAppUrl, isTlsError } from './client'
import { forgetConfig, saveConfig, type SecretStore } from './config'
import { deriveVaultKeyBytes, importVaultKey, toBase64 } from './vaultKey'

// `npm run mcp:setup` connects Claude Code to AuthTracker. Nothing secret is ever printed;
// the password is used once to make the vault key and is never stored.

export const DENY_RULES = ['Read(**/.env)', 'Read(**/.env.*)', 'Bash(cat *.env*)', 'Bash(type *.env*)']
const MAX_PASSWORD_TRIES = 3

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// Adds the .env deny rules to a Claude Code settings file and keeps everything else.
// A file that is not plain JSON, or has an unexpected shape, is never overwritten.
// The first backup is never replaced, so "restore the backup" always gets the original back.
export function addEnvDenyRules(file: string): { added: string[]; backup?: string; skipped?: string } {
  let settings: Record<string, unknown> = {}
  const exists = fs.existsSync(file)
  if (exists) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))
      if (!isObject(parsed)) throw new Error('not an object')
      settings = parsed
    } catch {
      return { added: [], skipped: 'The settings file is not plain JSON (it may have comments), so it was left untouched.' }
    }
  }
  if (settings.permissions !== undefined && !isObject(settings.permissions)) {
    return { added: [], skipped: 'The "permissions" part of the settings file is not what was expected, so it was left untouched.' }
  }
  const perms = (settings.permissions ?? {}) as Record<string, unknown>
  if (perms.deny !== undefined && !Array.isArray(perms.deny)) {
    return { added: [], skipped: 'The "deny" list in the settings file is not a list, so it was left untouched.' }
  }
  const deny = (perms.deny ?? []) as unknown[]
  const added = DENY_RULES.filter((rule) => !deny.includes(rule))
  if (added.length === 0) return { added: [] } // nothing to do: no backup, no write

  let backup: string | undefined
  if (exists) {
    backup = fs.existsSync(`${file}.bak`) ? `${file}.bak-${Date.now()}` : `${file}.bak`
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL)
  }
  settings.permissions = { ...perms, deny: [...deny, ...added] }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
  return { added, backup }
}

export interface SetupIo {
  ask(question: string): Promise<string>
  askSecret(question: string): Promise<string> // must not show what is typed
  print(text: string): void
}

export interface SetupDeps {
  fetch: typeof fetch
  store?: SecretStore
  settingsPath: string
  indexPath: string // absolute path of mcp/src/index.ts
  repoDir: string // absolute path of the project folder (holds node_modules)
  extraCaCerts?: string
}

// The line the owner pastes into a terminal. It runs the repo's own pinned tsx with node, so nothing is
// downloaded and no `cmd /c` is needed on Windows. Forward slashes work on Windows too.
export function mcpAddCommand(repoDir: string, indexPath: string, extraCaCerts?: string): string {
  const fwd = (p: string) => p.replace(/\\/g, '/')
  const envFlag = extraCaCerts?.trim() ? `-e "NODE_EXTRA_CA_CERTS=${fwd(extraCaCerts.trim())}" ` : ''
  return `claude mcp add ${envFlag}authtracker -- node "${fwd(repoDir)}/node_modules/tsx/dist/cli.mjs" "${fwd(indexPath)}"`
}

export async function runSetup(io: SetupIo, deps: SetupDeps): Promise<boolean> {
  const say = io.print

  let base: URL
  try {
    const rawUrl = (await io.ask('AuthTracker address [http://localhost:8787]: ')).trim() || 'http://localhost:8787'
    base = checkAppUrl(rawUrl)
  } catch (e) {
    say((e as Error).message)
    return false
  }

  const token = (await io.askSecret('Access code (starts with atk_, from Settings -> Connect AI tool): ')).trim()
  if (!/^atk_[A-Za-z0-9_-]+$/.test(token)) {
    say('That does not look like an access code (it starts with atk_).')
    return false
  }

  // The vault endpoint also proves the code works.
  let vault: { salt?: unknown; checkValue?: unknown } | null
  try {
    // redirect: 'error' so the code is never sent on to another host.
    const res = await deps.fetch(new URL('/api/vault', base).href, { headers: { authorization: `Bearer ${token}` }, redirect: 'error' })
    if (res.status === 401) {
      const err = (await res.json().catch(() => null)) as { error?: unknown } | null
      say(err?.error === 'token-expired'
        ? 'That code has expired. Create a new one in Settings -> Connect AI tool.'
        : 'That code is wrong, expired, or revoked. Create a new one in Settings -> Connect AI tool.')
      return false
    }
    if (res.status === 429) {
      const wait = res.headers.get('retry-after')
      const hint = wait && /^\d+$/.test(wait) ? ` Wait ${wait}s and try again.` : ' Wait a moment and try again.'
      say(`AuthTracker is temporarily rate-limiting requests (429).${hint}`)
      return false
    }
    if (!res.ok) {
      say(`AuthTracker answered ${res.status}. Check the address and try again.`)
      return false
    }
    vault = (await res.json().catch(() => null)) as typeof vault
  } catch (err) {
    if (isTlsError(err)) {
      say(`TLS certificate for ${base.origin} was not trusted. If you use a local CA (such as mkcert), set NODE_EXTRA_CA_CERTS to your CA root certificate file and run npm run mcp:setup again.`)
      return false
    }
    say(`Could not reach AuthTracker at ${base.origin}. Is it running?`)
    return false
  }
  if (!vault || typeof vault.salt !== 'string' || typeof vault.checkValue !== 'string') {
    say('That AuthTracker has no vault yet. Open the app and set a vault password first.')
    return false
  }

  // Same check the app does: the key must open the check value.
  let keyBytes: Uint8Array | null = null
  for (let attempt = 1; attempt <= MAX_PASSWORD_TRIES && !keyBytes; attempt++) {
    const bytes = await deriveVaultKeyBytes(await io.askSecret('Vault password: '), vault.salt)
    if (await verifyDeviceKey(await importVaultKey(bytes), vault.checkValue)) keyBytes = bytes
    else say(attempt < MAX_PASSWORD_TRIES ? 'Wrong vault password, try again.' : 'Wrong vault password three times. Nothing was saved.')
  }
  if (!keyBytes) return false

  try {
    await saveConfig({ url: base.origin, token, vaultKeyB64: toBase64(keyBytes) }, deps.store)
  } catch (e) {
    say(`Could not save to the credential store: ${(e as Error).message}`)
    return false
  }
  say('Saved to your OS credential store (the password itself is not stored).')

  const answer = (await io.ask('Block AI tools from reading .env files? (Y/n) ')).trim().toLowerCase()
  if (answer === '' || answer === 'y' || answer === 'yes') {
    const result = addEnvDenyRules(deps.settingsPath)
    if (result.skipped) say(result.skipped)
    else if (result.added.length === 0) say(`The .env block was already in ${deps.settingsPath}.`)
    else {
      say(`Added to ${deps.settingsPath}:\n  ${result.added.join('\n  ')}`)
      say(`To undo: delete those lines${result.backup ? `, or restore the backup ${result.backup}` : ''}.`)
      say('Note: these deny rules block common reads (Read, cat, type), not every shell command.')
    }
  } else {
    say('Skipped the .env block.')
  }

  say('\nLast step: run this once to connect Claude Code.\n')
  say(mcpAddCommand(deps.repoDir, deps.indexPath, deps.extraCaCerts))
  return true
}

// --- Real terminal wiring (not covered by tests) ---

// Reads one hidden line. No readline interface exists while this runs, so nothing can echo the keys.
function readHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin
    const wasRaw = stdin.isRaw
    const restore = () => {
      stdin.off('data', onData)
      stdin.setRawMode(wasRaw)
      stdin.pause()
    }
    let text = ''
    let escape: 'none' | 'start' | 'csi' = 'none' // skipping arrow keys, Delete and similar
    const onData = (chunk: Buffer) => {
      for (const ch of Array.from(chunk.toString('utf8'))) {
        if (escape === 'start') { escape = ch === '[' || ch === 'O' ? 'csi' : 'none'; continue }
        if (escape === 'csi') { if (ch >= '@' && ch <= '~') escape = 'none'; continue }
        if (ch === '\x1b') escape = 'start'
        else if (ch === '\r' || ch === '\n') {
          restore()
          process.stdout.write('\n')
          return resolve(text)
        } else if (ch === '\x03') { // Ctrl+C
          restore()
          process.stdout.write('\n')
          process.exit(130)
        } else if (ch === '\x7f' || ch === '\b') text = Array.from(text).slice(0, -1).join('')
        else if (ch >= ' ') text += ch
      }
    }
    process.stdout.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

export function terminalIo(): SetupIo {
  return {
    // A fresh readline for each normal question, closed straight after.
    // terminal: false turns off readline's line redrawing, which garbles long prompts in narrow terminals.
    ask: (q) =>
      new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false })
        rl.question(q, (answer) => { rl.close(); resolve(answer) })
      }),
    askSecret: readHidden,
    print: (t) => console.log(t),
  }
}

async function main() {
  if (process.argv.includes('--forget')) {
    await forgetConfig()
    console.log('Removed the saved AuthTracker settings from this computer.')
    console.log('Also revoke the access code in AuthTracker: Settings -> Connect AI tool.')
    return
  }
  if (!process.stdin.isTTY) {
    console.error('Run this in a normal terminal window, so your password can be typed without showing on screen.')
    process.exit(1)
  }
  const ok = await runSetup(terminalIo(), {
    fetch,
    settingsPath: path.join(os.homedir(), '.claude', 'settings.json'),
    indexPath: path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'),
    repoDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'),
    extraCaCerts: process.env.NODE_EXTRA_CA_CERTS,
  })
  process.exit(ok ? 0 : 1)
}

// Only run when started directly; tests import this file.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error('Setup stopped because of an unexpected problem. Nothing secret was printed; please try again.')
    process.exit(1)
  })
}
