import { providerKey } from '../../src/shared/providers'
import type { EnvTag } from '../../src/shared/types'
import { EXPIRY_WARNING_DAYS, KINDS, daysUntil, isEnvName, isPublic, last4, validDate } from '../../src/web/credentials'
import type { Snapshot } from './client'
import { inspectTarget, NOT_IGNORED, writeEnvFile } from './envFile'

// The MCP tools, as plain functions over a decrypted snapshot.
// Rule: a secret value is never part of any result. Secret kinds show only their last 4 characters.

export class ToolError extends Error {}

type Provider = Snapshot['providers'][number]
type Ambiguous = { ambiguous: { id: string; name: string; org: string }[] }

// Very short secrets would be fully shown by "last 4", so they show nothing.
const safeLast4 = (value: string): string | null => (value.length >= 8 ? last4(value) : null)

const credsOf = (snap: Snapshot, providerId: string) => snap.credentials.filter((c) => c.providerId === providerId)
const loginOf = (snap: Snapshot, p: Provider) => (p.meta.loginId ? snap.accounts.find((a) => a.id === p.meta.loginId) ?? null : null)
const has = (text: string, q: string) => text.toLowerCase().includes(q)

// An exact id first, then a case-insensitive name. Several providers with that name → the candidates.
function resolve(snap: Snapshot, nameOrId: string): Provider | Ambiguous {
  const byId = snap.providers.find((p) => p.id === nameOrId.trim())
  if (byId) return byId
  const matches = snap.providers.filter((p) => providerKey(p.name) === providerKey(nameOrId))
  // The input is not repeated in the message (see envFile.ts).
  if (matches.length === 0) throw new ToolError('No provider with that name or id. Use list_providers to see the names.')
  if (matches.length > 1) return { ambiguous: matches.map((p) => ({ id: p.id, name: p.name, org: p.meta.org })) }
  return matches[0]
}

function unreadableNote(snap: Snapshot) {
  return snap.unreadable > 0 ? { note: `${snap.unreadable} item(s) could not be decrypted and are left out.` } : {}
}

export function listProviders(snap: Snapshot, query?: string, today = new Date()) {
  const q = (query ?? '').trim().toLowerCase()
  const providers = snap.providers
    .filter((p) => {
      if (!q) return true
      const creds = credsOf(snap, p.id)
      return [p.name, p.meta.org, p.meta.template, ...creds.flatMap((c) => [c.data.label, c.data.envName, c.data.usedIn])].some((t) => has(t, q))
    })
    .map((p) => {
      const creds = credsOf(snap, p.id)
      const days = creds.filter((c) => validDate(c.data.expires)).map((c) => daysUntil(c.data.expires, today))
      return {
        id: p.id,
        name: p.name,
        org: p.meta.org,
        credentials: creds.length,
        envs: [...new Set(creds.map((c) => c.data.env))],
        loginEmail: loginOf(snap, p)?.email ?? null,
        expiring: days.filter((d) => d >= 0 && d <= EXPIRY_WARNING_DAYS).length,
        expired: days.filter((d) => d < 0).length,
      }
    })
  return { providers, ...unreadableNote(snap) }
}

export function getProvider(snap: Snapshot, nameOrId: string) {
  const p = resolve(snap, nameOrId)
  if ('ambiguous' in p) return p
  const login = loginOf(snap, p)
  return {
    id: p.id,
    name: p.name,
    org: p.meta.org,
    template: p.meta.template,
    dashboardUrl: p.meta.dashboardUrl,
    notes: p.meta.notes,
    login: login ? { id: login.id, site: login.name, email: login.email, url: login.url } : null,
    credentials: credsOf(snap, p.id).map(({ id, data: d }) => ({
      id,
      label: d.label,
      kind: d.kind,
      kindLabel: KINDS[d.kind].label,
      env: d.env,
      envName: d.envName,
      usedIn: d.usedIn,
      notes: d.notes,
      expires: d.expires,
      rotated: d.rotated,
      last4: safeLast4(d.value),
      ...(isPublic(d.kind) ? { value: d.value } : {}), // full value only for public kinds
      oldKeyDeleteBy: d.previous?.deleteBy ?? null, // the old key's value is never shown
    })),
    ...unreadableNote(snap),
  }
}

export function findLogin(snap: Snapshot, query: string) {
  const q = query.trim().toLowerCase()
  const logins = snap.accounts
    .filter((a) => !q || [a.name, a.url, a.email, a.workspace].some((t) => has(t, q)))
    .map((a) => ({
      id: a.id,
      site: a.name,
      url: a.url,
      email: a.email,
      methods: a.methods,
      twoFactor: a.tfa,
      recoveryLocation: a.recoveryLocation,
      workspace: a.workspace,
      billing: a.billing,
      providers: snap.providers.filter((p) => p.meta.loginId === a.id).map((p) => p.name),
    }))
  return { logins }
}

export function expiring(snap: Snapshot, days = EXPIRY_WARNING_DAYS, today = new Date()) {
  const nameOf = (providerId: string) => snap.providers.find((p) => p.id === providerId)?.name ?? '(unknown provider)'
  const credentials = []
  const oldKeys = []
  for (const { id, providerId, data: d } of snap.credentials) {
    if (validDate(d.expires)) {
      const left = daysUntil(d.expires, today)
      if (left <= days) {
        credentials.push({
          provider: nameOf(providerId), providerId, credentialId: id, label: d.label, env: d.env,
          expires: d.expires, daysLeft: left, status: left < 0 ? 'expired' : 'expiring',
        })
      }
    }
    if (d.previous) oldKeys.push({ provider: nameOf(providerId), providerId, credentialId: id, label: d.label, deleteBy: d.previous.deleteBy })
  }
  return { credentials, oldKeys }
}

// What the user is shown when asked to confirm a write. Names only, never values.
export interface ConfirmRequest { provider: string; env: EnvTag; file: string; names: string[]; reason: string }
export type Confirm = (req: ConfirmRequest) => Promise<boolean>

export const NOT_CONFIRMED = 'Not written. Confirm in Claude Code, or use Copy as .env in the AuthTracker app.'

export async function writeEnv(
  snap: Snapshot,
  args: { provider: string; env: EnvTag; path: string; mode: 'merge' | 'replace' },
  confirm: Confirm = async () => false,
): Promise<{ written: string[]; file: string; warnings: string[] }> {
  const p = resolve(snap, args.provider)
  if ('ambiguous' in p) {
    const list = p.ambiguous.map((a) => `${a.name}${a.org ? ` (${a.org})` : ''} id ${a.id}`).join('; ')
    throw new ToolError(`Several providers have that name: ${list}. Call write_env again with the id.`)
  }

  const inEnv = credsOf(snap, p.id).filter((c) => c.data.env === args.env)
  const usable = inEnv.filter((c) => isEnvName(c.data.envName.trim()) && c.data.value !== '')
  if (usable.length === 0) {
    throw new ToolError(`Nothing to write: ${p.name} has no ${args.env} credentials with a .env name. Set the ".env name" field in the app first.`)
  }

  const live = args.env === 'live' || args.env === 'prod'
  const warnings: string[] = []
  if (live) warnings.push('These are live/production keys.')
  const skipped = inEnv.length - usable.length
  if (skipped > 0) {
    warnings.push(`${skipped} ${args.env} credential${skipped === 1 ? ' has' : 's have'} no .env name (or no value) and ${skipped === 1 ? 'was' : 'were'} skipped.`)
  }

  // No prototype: a name like __proto__ is stored like any other instead of being dropped.
  const lines: Record<string, string> = Object.create(null)
  for (const c of usable) {
    const name = c.data.envName.trim()
    if (Object.hasOwn(lines, name)) warnings.push(`${name} is set by more than one ${args.env} credential; the last one was written.`)
    lines[name] = c.data.value
  }
  const names = Object.keys(lines)

  // Refuse a file git would commit. Live keys, or a folder git can't vouch for, need the user's yes.
  const target = await inspectTarget(args.path)
  if (target.git === 'not-ignored') throw new ToolError(NOT_IGNORED)
  const reasons = [
    ...(live ? ['These are live/production keys.'] : []),
    ...(target.git === 'ignored' ? [] : ["The folder is not in a git repository (or git can't verify it)."]),
  ]
  if (reasons.length > 0 && !(await confirm({ provider: p.name, env: args.env, file: target.file, names, reason: reasons.join(' ') }))) {
    throw new ToolError(NOT_CONFIRMED)
  }

  const result = await writeEnvFile(target.file, lines, args.mode)
  return { written: names, file: result.file, warnings: [...warnings, ...result.warnings] }
}
