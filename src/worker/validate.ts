import { DEFAULT_TOKEN_DAYS, MAX_RESTORE_BYTES, MAX_RESTORE_ROWS, MAX_TOKEN_DAYS } from '../shared/limits'
import { SIGN_IN_METHODS, TFA_TYPES, type KeyType, type SignInMethod, type TfaType } from '../shared/types'
import { normalizeProvider } from '../shared/providers'

export { DEFAULT_TOKEN_DAYS, MAX_RESTORE_BYTES, MAX_RESTORE_ROWS, MAX_TOKEN_DAYS }
export const MAX_NAME = 200
export const MAX_EMAIL = 320
export const MAX_URL = 2048
export const MAX_CIPHERTEXT = 16_384
export const MAX_SALT = 128
export const MAX_CHECK_VALUE = 512
export const MAX_IMPORT_ROWS = 5_000
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024
export const MAX_REQUEST_BYTES = 128 * 1024
export const MAX_JSON_CHUNK_BYTES = 500_000
export const PAYLOAD_TOO_LARGE = Symbol('payload-too-large')

const KEY_TYPES: string[] = ['secret', 'public']
const CIPHERTEXT = /^v1\.[A-Za-z0-9+/]+={0,2}\.[A-Za-z0-9+/]+={0,2}$/
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export const isCiphertext = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= MAX_CIPHERTEXT && CIPHERTEXT.test(v)
// New v2 columns (provider meta, credential data) allow bigger ciphertext.
export const MAX_CIPHERTEXT_V2 = 32_768

// 'ok', 'too-large' (right shape, over the cap) or 'invalid' (not ciphertext).
export function checkBlob(v: unknown): 'ok' | 'too-large' | 'invalid' {
  if (typeof v !== 'string' || !CIPHERTEXT.test(v)) return 'invalid'
  return v.length > MAX_CIPHERTEXT_V2 ? 'too-large' : 'ok'
}

// A new updatedAt that is always different from the old one, even within the same millisecond.
export function nextUpdatedAt(previous: string): string {
  const now = Date.now()
  return new Date(Math.max(now, Date.parse(previous) + 1)).toISOString()
}

export const isBase64 = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= MAX_SALT && BASE64.test(v)
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// Non-empty text with tidy spacing up to maxLength, or null.
function text(v: unknown, maxLength = MAX_NAME): string | null {
  if (typeof v !== 'string') return null
  const normalized = normalizeProvider(v)
  return normalized && normalized.length <= maxLength ? normalized : null
}

// The fields we accept. Extra fields in a request are left out of the result.
export type KeyFields = { provider: string; type: KeyType; ciphertext: string }
export type AccountFields = {
  name: string; url: string; email: string
  method: SignInMethod // always methods[0]
  methods?: SignInMethod[] // left out when only the old "method" was sent
  tfa: TfaType
  recoveryLocation: string; workspace: string; billing: string
}

// A short free-text field: may be empty, trimmed, up to MAX_NAME characters. Null when invalid.
function shortText(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  return trimmed.length <= MAX_NAME ? trimmed : null
}

// A non-empty list of known sign-in methods without repeats, or null.
function methodList(v: unknown): SignInMethod[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > SIGN_IN_METHODS.length) return null
  if (!v.every((m) => typeof m === 'string' && SIGN_IN_METHODS.includes(m as SignInMethod))) return null
  return [...new Set(v as SignInMethod[])]
}

// Both checkers return the cleaned fields, or null if anything is invalid.
// `partial` is for PUT: only the fields that are present are checked and returned.
export function checkKey(o: Record<string, unknown>, partial = false): Partial<KeyFields> | null {
  const out: Partial<KeyFields> = {}
  if (!partial || 'provider' in o) {
    const provider = text(o.provider, MAX_NAME)
    if (!provider) return null
    out.provider = provider
  }
  if (!partial || 'type' in o) {
    if (typeof o.type !== 'string' || !KEY_TYPES.includes(o.type)) return null
    out.type = o.type as KeyType
  }
  if (!partial || 'ciphertext' in o) {
    if (!isCiphertext(o.ciphertext)) return null
    out.ciphertext = o.ciphertext
  }
  return out
}

export function checkAccount(o: Record<string, unknown>, partial = false): Partial<AccountFields> | null {
  const out: Partial<AccountFields> = {}
  if (!partial || 'name' in o) {
    const name = text(o.name, MAX_NAME)
    if (!name) return null
    out.name = name
  }
  if (!partial || 'url' in o) {
    if (typeof o.url !== 'string') return null
    const url = o.url.trim()
    if (url.length > MAX_URL) return null
    out.url = url
  }
  if (!partial || 'email' in o) {
    if (typeof o.email !== 'string') return null
    const email = o.email.trim()
    if (!email || email.length > MAX_EMAIL) return null
    out.email = email
  }
  // "methods" is the new list; an old client sends one "method", which becomes a list of one.
  if ('methods' in o) {
    const methods = methodList(o.methods)
    if (!methods) return null
    out.methods = methods
    out.method = methods[0]
  } else if (!partial || 'method' in o) {
    if (typeof o.method !== 'string' || !SIGN_IN_METHODS.includes(o.method as SignInMethod)) return null
    out.method = o.method as SignInMethod
  }
  if ('tfa' in o) {
    if (typeof o.tfa !== 'string' || !TFA_TYPES.includes(o.tfa as TfaType)) return null
    out.tfa = o.tfa as TfaType
  } else if (!partial) {
    out.tfa = 'unknown'
  }
  for (const key of ['recoveryLocation', 'workspace', 'billing'] as const) {
    if (key in o) {
      const value = shortText(o[key])
      if (value === null) return null
      out[key] = value
    } else if (!partial) {
      out[key] = ''
    }
  }
  return out
}

export type AccessTokenFields = { label: string; expiresInDays: number | null }

export function checkAccessToken(o: Record<string, unknown>): AccessTokenFields | null {
  if (typeof o.label !== 'string') return null
  const label = o.label.trim()
  if (!label || label.length > MAX_NAME) return null
  if (!('expiresInDays' in o) || o.expiresInDays === undefined) {
    return { label, expiresInDays: DEFAULT_TOKEN_DAYS }
  }
  if (o.expiresInDays === null) {
    return { label, expiresInDays: null }
  }
  if (
    typeof o.expiresInDays === 'number' &&
    Number.isInteger(o.expiresInDays) &&
    o.expiresInDays >= 1 &&
    o.expiresInDays <= MAX_TOKEN_DAYS
  ) {
    return { label, expiresInDays: o.expiresInDays }
  }
  return null
}

// Read the JSON body; null when invalid JSON, or PAYLOAD_TOO_LARGE when exceeding maxBytes.
export async function readJson(req: Request, maxBytes = MAX_REQUEST_BYTES): Promise<unknown> {
  if (!req.body) {
    try {
      return await req.json()
    } catch {
      return null
    }
  }
  const cl = Number(req.headers.get('content-length'))
  if (Number.isFinite(cl) && cl > maxBytes) return PAYLOAD_TOO_LARGE
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return PAYLOAD_TOO_LARGE
      }
      chunks.push(value)
    }
  } catch {
    return null
  }
  const buf = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    buf.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(buf))
  } catch {
    return null
  }
}

// Split serialized rows into JSON array strings bounded by both byte size (for D1 parameter limits) and row count.
export function chunkJsonByBytes<T>(
  rows: T[],
  toJson: (r: T) => unknown,
  maxBytes = MAX_JSON_CHUNK_BYTES,
  maxRows = 500,
): string[] {
  const encoder = new TextEncoder()
  const chunks: string[] = []
  let items: string[] = []
  let bytes = 2 // '[' + ']'
  for (const row of rows) {
    const serialized = JSON.stringify(toJson(row))
    const itemBytes = encoder.encode(serialized).byteLength + (items.length > 0 ? 1 : 0)
    if (items.length > 0 && (items.length >= maxRows || bytes + itemBytes > maxBytes)) {
      chunks.push(`[${items.join(',')}]`)
      items = []
      bytes = 2
    }
    items.push(serialized)
    bytes += encoder.encode(serialized).byteLength + (items.length > 1 ? 1 : 0)
  }
  if (items.length > 0) chunks.push(`[${items.join(',')}]`)
  return chunks
}
