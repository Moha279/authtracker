import type { Database } from '../server/db'

// Who may add a passkey. AuthTracker has exactly one owner:
// - the first passkey needs SETUP_SECRET,
// - every later passkey needs a one-time device code made by a signed-in device.

export type RegisterRefusal = 'setup-secret' | 'device-code'

export function canRegister(
  state: { ownerExists: boolean },
  input: { setupSecret?: string; deviceCode?: string },
  env: { SETUP_SECRET: string },
  deviceCodeValid: boolean,
): { ok: true } | { ok: false; reason: RegisterRefusal } {
  if (state.ownerExists) {
    // Once there is an owner, the setup secret alone is never enough.
    return deviceCodeValid ? { ok: true } : { ok: false, reason: 'device-code' }
  }
  const secretOk = Boolean(env.SETUP_SECRET) && safeEqual(input.setupSecret ?? '', env.SETUP_SECRET)
  return secretOk ? { ok: true } : { ok: false, reason: 'setup-secret' }
}

// Compare two strings in constant time, so an attacker cannot guess the
// secret one character at a time by measuring how fast we say "no".
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  }
  return diff === 0
}

// ---- Device codes ----

// No 0/O, 1/I/L: easy to read off one screen and type on another.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 12
const CODE_MINUTES = 10

function randomCode(): string {
  let code = ''
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1))
    // Skip bytes above the largest multiple of the alphabet size, so every letter is equally likely.
    if (byte < 256 - (256 % CODE_ALPHABET.length)) code += CODE_ALPHABET[byte % CODE_ALPHABET.length]
  }
  return code
}

export async function createDeviceCode(db: Database, now = new Date()): Promise<string> {
  const code = randomCode()
  const expires = new Date(now.getTime() + CODE_MINUTES * 60 * 1000)
  await db.prepare('DELETE FROM device_codes WHERE expires_at <= ?').bind(now.toISOString()).run() // tidy up old ones
  await db.prepare('INSERT INTO device_codes (code, expires_at) VALUES (?, ?)').bind(code, expires.toISOString()).run()
  return code
}

export async function isDeviceCodeValid(db: Database, code: string | undefined, now = new Date()): Promise<boolean> {
  if (!code) return false
  const row = await db.prepare('SELECT code FROM device_codes WHERE code = ? AND expires_at > ?')
    .bind(code, now.toISOString())
    .first()
  return row !== null
}

// Use a code up. Returns true only for the one call that actually deleted it,
// so the same code can never add two passkeys.
export async function consumeDeviceCode(db: Database, code: string, now = new Date()): Promise<boolean> {
  const result = await db.prepare('DELETE FROM device_codes WHERE code = ? AND expires_at > ?')
    .bind(code, now.toISOString())
    .run()
  return result.meta.changes === 1
}

export async function ownerExists(db: Database): Promise<boolean> {
  return (await db.prepare('SELECT id FROM credentials LIMIT 1').first()) !== null
}
