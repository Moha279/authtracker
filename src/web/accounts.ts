// Pure logic for the Auth Tracker tab (no page code here, so tests can import it).
import type { AccountRow, SignInMethod, TfaType } from '../shared/types'
import { plural } from './keysData'
import { TEMPLATES } from './templates'

export const METHOD_LABELS: Record<SignInMethod, string> = {
  google: 'Google',
  github: 'GitHub',
  apple: 'Apple',
  microsoft: 'Microsoft',
  email: 'Email + password',
  passkey: 'Passkey',
  other: 'Other',
}

export const METHODS = Object.keys(METHOD_LABELS) as SignInMethod[]

export const TFA_LABELS: Record<TfaType, string> = {
  app: 'Authenticator app',
  sms: 'SMS',
  passkey: 'Passkey',
  key: 'Security key',
  none: 'No 2FA',
  unknown: 'Not set',
}

// Tap a sign-in method pill: add it, or remove it. At least one always stays selected.
export function toggleMethod(current: SignInMethod[], method: SignInMethod): SignInMethod[] {
  if (!current.includes(method)) return [...current, method]
  return current.length === 1 ? current : current.filter((m) => m !== method)
}

// Brand colour for known providers (ignoring case), otherwise a steady hashed colour.
export function colorOf(name: string): string {
  const key = name.trim().toLowerCase()
  const match = Object.keys(TEMPLATES).find((t) => t !== 'Custom' && t.toLowerCase() === key)
  if (match) return TEMPLATES[match].color
  let n = 0
  for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) % 360
  return `hsl(${n} 45% 42%)`
}

// The numbers in the top row. googlePct is a whole number, 0 when there are no accounts.
export function stats(rows: AccountRow[]): { total: number; googlePct: number; passkeys: number; withoutTfa: number } {
  const total = rows.length
  const google = rows.filter((r) => r.methods.includes('google')).length
  return {
    total,
    googlePct: total === 0 ? 0 : Math.round((google / total) * 100),
    passkeys: rows.filter((r) => r.methods.includes('passkey')).length,
    withoutTfa: rows.filter((r) => r.tfa === 'none').length,
  }
}

// Search box: keep accounts whose name, link, email or workspace contains the typed text.
export function filterAccounts(rows: AccountRow[], query: string): AccountRow[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return rows
  return rows.filter((r) => [r.name, r.url, r.email, r.workspace].some((f) => f.toLowerCase().includes(needle)))
}

// The letter an account is filed under: A to Z, or # for numbers and symbols.
export function letterOf(name: string): string {
  const first = name.trim().charAt(0).toUpperCase()
  return /^[A-Z]$/.test(first) ? first : '#'
}

// Which letters have at least one account ('#' sorts first).
export function letterIndex(rows: AccountRow[]): string[] {
  return [...new Set(rows.map((r) => letterOf(r.name)))].sort()
}

// Show the jump bar only when the filtered list has more than 12 rows.
export function visibleLetters(shown: AccountRow[]): string[] {
  return shown.length > 12 ? letterIndex(shown) : []
}

// Emails already used, for the quick-pick chips (deduplicated case-insensitively).
export function knownEmails(rows: AccountRow[]): string[] {
  const seen = new Map<string, string>()
  for (const r of rows) {
    const email = r.email.trim()
    if (!email) continue
    const key = email.toLowerCase()
    if (!seen.has(key)) seen.set(key, email)
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

// Only web links may be opened. A link with no scheme gets https://.
export function safeUrl(url: string): string | null {
  const text = url.trim()
  if (!text || text.startsWith('//')) return null
  let candidate: string
  if (/^https?:\/\//i.test(text)) {
    candidate = text
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]+:\d+/.test(text)) {
    return null
  } else {
    candidate = `https://${text}`
  }
  try {
    const parsed = new URL(candidate)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return null
    return candidate
  } catch {
    return null
  }
}

// authtracker-YYYY-MM-DD.csv, using the local date.
export function exportFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `authtracker-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`
}

// The delete-login confirm text.
export function deleteLoginText(name: string, linkedCount: number): string {
  const base = `This removes ${name} from AuthTracker on all your devices. It does not close the account itself.`
  if (linkedCount <= 0) return base
  return `${base} ${plural(linkedCount, 'provider')} will lose ${linkedCount === 1 ? 'its' : 'their'} login link.`
}
