import type { CredentialData, CredentialKind, EnvTag, ProviderMeta } from '../shared/types'
import { decryptKey, encryptKey } from './vault'

// No DOM here: the Node MCP server imports this file too.

export const KINDS: Record<CredentialKind, { label: string; public: boolean }> = {
  publishable: { label: 'Publishable key', public: true },
  secret: { label: 'Secret key', public: false },
  restricted: { label: 'Restricted key', public: false },
  webhook: { label: 'Webhook secret', public: false },
  clientId: { label: 'Client ID', public: true },
  clientSecret: { label: 'Client secret', public: false },
  token: { label: 'Token', public: false },
  accessKeyId: { label: 'Access key ID', public: true },
  connection: { label: 'Connection string', public: false },
  privateKey: { label: 'Private key (file)', public: false },
  projectId: { label: 'Project / account ID', public: true },
  other: { label: 'Other', public: false },
}

export const ENV_LABEL: Record<EnvTag, string> = {
  live: 'Live', test: 'Test', prod: 'Production', staging: 'Staging', dev: 'Development', none: 'No environment',
}

export const MAX_VALUE = 16_384
export const EXPIRY_WARNING_DAYS = 30

export class TooLargeError extends Error {}

export const isPublic = (kind: CredentialKind): boolean => KINDS[kind].public
export const last4 = (value: string): string => value.slice(-4)

// ---- Seal / open (JSON inside the vault cipher) ----


// Decoded JSON is not trusted: it must be a plain object, and each field is checked.
function parseObject(text: string): Record<string, unknown> {
  let v: unknown
  try { v = JSON.parse(text) } catch { throw new Error('Unreadable credential') }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('Unreadable credential')
  return v as Record<string, unknown>
}

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

function cleanCredential(o: Record<string, unknown>): CredentialData {
  const p = o.previous as Record<string, unknown> | null
  const previous =
    p && typeof p === 'object' && typeof p.value === 'string' && typeof p.replacedOn === 'string' && typeof p.deleteBy === 'string'
      ? { value: p.value, replacedOn: p.replacedOn, deleteBy: p.deleteBy }
      : null
  return {
    label: str(o.label),
    kind: typeof o.kind === 'string' && o.kind in KINDS ? (o.kind as CredentialKind) : 'other',
    env: typeof o.env === 'string' && o.env in ENV_LABEL ? (o.env as EnvTag) : 'none',
    value: str(o.value),
    envName: str(o.envName),
    usedIn: str(o.usedIn),
    notes: str(o.notes),
    expires: str(o.expires),
    rotated: str(o.rotated),
    previous,
  }
}

function cleanMeta(o: Record<string, unknown>): ProviderMeta {
  return {
    template: str(o.template, 'Custom'),
    loginId: typeof o.loginId === 'string' ? o.loginId : null,
    org: str(o.org),
    dashboardUrl: str(o.dashboardUrl),
    notes: str(o.notes),
  }
}

export async function sealCredential(key: CryptoKey, d: CredentialData): Promise<string> {
  if (d.value.length > MAX_VALUE) throw new TooLargeError('Value is too large (16 KB max)')
  return encryptKey(key, JSON.stringify(d))
}

export async function openCredential(key: CryptoKey, ciphertext: string): Promise<CredentialData> {
  return cleanCredential(parseObject(await decryptKey(key, ciphertext)))
}

export const sealMeta = (key: CryptoKey, m: ProviderMeta): Promise<string> => encryptKey(key, JSON.stringify(m))

export async function openMeta(key: CryptoKey, ciphertext: string): Promise<ProviderMeta> {
  return cleanMeta(parseObject(await decryptKey(key, ciphertext)))
}

// ---- Detect kind / environment from a pasted value ----

export interface Detected {
  kind: CredentialKind
  env: EnvTag | null
  provider: string | null
  confident: boolean
}

// [pattern, kind, env, provider, confident]. Unverified prefixes are only suggestions.
const PREFIXES: [RegExp, CredentialKind, EnvTag | null, string | null, boolean][] = [
  [/^sk_live_/, 'secret', 'live', 'Stripe', true],
  [/^sk_test_/, 'secret', 'test', 'Stripe', true],
  [/^pk_live_/, 'publishable', 'live', 'Stripe', true],
  [/^pk_test_/, 'publishable', 'test', 'Stripe', true],
  [/^rk_live_/, 'restricted', 'live', 'Stripe', true],
  [/^rk_test_/, 'restricted', 'test', 'Stripe', true],
  [/^sk-ant-api/, 'secret', 'none', 'Anthropic', true],
  [/^AKIA[0-9A-Z]{16}$/, 'accessKeyId', null, 'AWS', true],
  [/^sb_secret_/, 'secret', null, 'Supabase', true],
  [/^sb_publishable_/, 'publishable', null, 'Supabase', true],
  [/^GOCSPX-/, 'clientSecret', null, 'Google OAuth', true],
  [/\.apps\.googleusercontent\.com$/, 'clientId', null, 'Google OAuth', true],
  [/^-----BEGIN/, 'privateKey', null, null, true],
  [/^(postgres|postgresql|mysql|mongodb(\+srv)?):\/\//, 'connection', null, null, true],
  // Unverified
  [/^whsec_/, 'webhook', null, 'Stripe', false],
  [/^github_pat_|^ghp_/, 'token', 'none', 'GitHub', false],
  [/^sk-proj-/, 'secret', 'none', 'OpenAI', false],
  [/^re_/, 'secret', 'none', 'Resend', false],
  [/^cfk_/, 'secret', 'none', 'Cloudflare', false],
]

export function detect(value: string): Detected | null {
  const v = value.trim()
  for (const [re, kind, env, provider, confident] of PREFIXES) {
    if (re.test(v)) return { kind, env, provider, confident }
  }
  return null
}

// ---- Things that need attention ----

export interface AttentionItem { providerId: string; credentialId: string; label: string; text: string }

export function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

// Whole days from a YYYY-MM-DD string to today, both in UTC (no timezone off-by-one).
export function daysUntil(date: string, today: Date): number {
  const [y, m, d] = date.split('-').map(Number)
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  return Math.round((Date.UTC(y, m - 1, d) - todayUtc) / 86_400_000)
}

export function attention(
  items: { provider: string; providerId: string; id: string; data: CredentialData }[],
  today: Date,
): AttentionItem[] {
  const out: AttentionItem[] = []
  for (const { provider, providerId, id, data } of items) {
    const base = { providerId, credentialId: id, label: data.label ? `${provider} · ${data.label}` : provider }
    if (validDate(data.expires)) {
      const days = daysUntil(data.expires, today)
      if (days < 0) out.push({ ...base, text: `expired ${-days}d ago` })
      else if (days <= EXPIRY_WARNING_DAYS) out.push({ ...base, text: days === 0 ? 'expires today' : `expires in ${days}d` })
    }
    if (data.previous) out.push({ ...base, text: `delete old key by ${data.previous.deleteBy}` })
  }
  return out
}

// ---- .env text ----

const NEEDS_QUOTES = /[\s#"'`\\=$]/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// A name dotenv can read (letters, digits, underscore; not starting with a digit).
export const isEnvName = (name: string): boolean => ENV_NAME.test(name)

// Quoted the way dotenv (15 or newer) reads it back: single quotes keep everything verbatim, even across several lines.
// Double quotes (newlines written as \n) are only used when the value itself contains a '.
// Exported so the MCP .env writer formats values exactly like the app's "Copy as .env".
export function envValue(value: string): string {
  if (!NEEDS_QUOTES.test(value)) return value
  if (!value.includes("'")) return `'${value}'`
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n').replace(/\r/g, '\\r')}"`
}

export function envLines(items: CredentialData[]): string {
  return items
    .filter((d) => ENV_NAME.test(d.envName.trim()))
    .map((d) => `${d.envName.trim()}=${envValue(d.value)}`)
    .join('\n')
}
