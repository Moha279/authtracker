import { Hono } from 'hono'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { decodeClientDataJSON } from '@simplewebauthn/server/helpers'
import type { Database } from '../../server/db'
import type { Env } from '../index'
import { attemptSucceeded, checkBlocked, consumeQuota, loginOptionsLimiter, startAttempt } from '../rateLimit'
import { canRegister, consumeDeviceCode, createDeviceCode, isDeviceCodeValid, ownerExists } from '../owner'
import { PAYLOAD_TOO_LARGE, isObject, readJson } from '../validate'
import {
  clearedSessionCookie,
  createSession,
  deleteSession,
  isSignedIn,
  requireAuth,
  sessionCookie,
} from '../session'

// Single owner: every passkey belongs to the same fixed user.
const USER_NAME = 'owner'
const USER_ID = new TextEncoder().encode('authtracker-owner')
const CHALLENGE_MINUTES = 5
const MAX_LIVE_LOGIN_CHALLENGES = 1000

type Kind = 'register' | 'login'
type ChallengeRow = { challenge: string; device_code: string | null }
type CredentialRow = { id: string; public_key: ArrayBuffer | number[]; counter: number; transports: string | null }

const auth = new Hono<{ Bindings: Env }>()

async function readAuthBody(req: Request): Promise<Record<string, unknown> | typeof PAYLOAD_TOO_LARGE> {
  const raw = await readJson(req)
  if (raw === PAYLOAD_TOO_LARGE) return PAYLOAD_TOO_LARGE
  return isObject(raw) ? raw : {}
}

async function saveChallenge(db: Database, challenge: string, kind: Kind, deviceCode: string | null = null) {
  const expires = new Date(Date.now() + CHALLENGE_MINUTES * 60 * 1000)
  await db.prepare('DELETE FROM challenges WHERE expires_at <= ?').bind(new Date().toISOString()).run() // tidy up old ones
  // The challenge itself (random, from the library) is the row id.
  await db.prepare('INSERT INTO challenges (id, challenge, kind, expires_at, device_code) VALUES (?, ?, ?, ?, ?)')
    .bind(challenge, challenge, kind, expires.toISOString(), deviceCode)
    .run()
  if (kind === 'login') {
    await db.prepare(
      `DELETE FROM challenges
       WHERE kind = 'login' AND id NOT IN (
         SELECT id FROM challenges WHERE kind = 'login' ORDER BY expires_at DESC, rowid DESC LIMIT ?
       )`,
    )
      .bind(MAX_LIVE_LOGIN_CHALLENGES)
      .run()
  }
}

// Find the challenge the browser signed and delete it, so it can be used only once.
// Returns null when the response is malformed, the challenge is unknown, or it has expired.
async function takeChallenge(db: Database, response: unknown, kind: Kind): Promise<ChallengeRow | null> {
  let challenge: string
  try {
    const clientData = (response as { response: { clientDataJSON: string } }).response.clientDataJSON
    challenge = decodeClientDataJSON(clientData).challenge
  } catch {
    return null
  }
  // One DELETE ... RETURNING: of two parallel requests only one gets the row.
  const row = await db.prepare('DELETE FROM challenges WHERE id = ? AND kind = ? RETURNING challenge, device_code, expires_at')
    .bind(challenge, kind)
    .first<ChallengeRow & { expires_at: string }>()
  if (!row) return null
  if (row.expires_at <= new Date().toISOString()) return null
  return row
}

async function allCredentials(db: Database): Promise<CredentialRow[]> {
  const { results } = await db.prepare('SELECT id, public_key, counter, transports FROM credentials').all<CredentialRow>()
  return results
}

function transportsOf(row: CredentialRow): string[] | undefined {
  if (!row.transports) return undefined
  try {
    return JSON.parse(row.transports) as string[]
  } catch {
    return undefined
  }
}

// Sign in: make a session and send its cookie.
async function signIn(c: { env: Env; header: (name: string, value: string) => void }) {
  const token = await createSession(c.env.DB)
  c.header('Set-Cookie', sessionCookie(token))
}

auth.get('/status', async (c) => {
  return c.json({ ownerExists: await ownerExists(c.env.DB), signedIn: await isSignedIn(c) })
})

// Setup secret / device code / passkey guesses. startAttempt counts each try before any await and
// attemptSucceeded takes the count back, so only failures stay counted (see rateLimit.ts).
auth.post('/register/options', async (c) => {
  const limited = startAttempt(c, 'register')
  if (limited) return limited
  const body = await readAuthBody(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  const input = {
    setupSecret: typeof body.setupSecret === 'string' ? body.setupSecret : undefined,
    deviceCode: typeof body.deviceCode === 'string' ? body.deviceCode.replace(/[\s-]+/g, '').toUpperCase() : undefined,
  }
  const hasOwner = await ownerExists(c.env.DB)
  const codeValid = await isDeviceCodeValid(c.env.DB, input.deviceCode)
  const verdict = canRegister({ ownerExists: hasOwner }, input, c.env, codeValid)
  if (!verdict.ok) return c.json({ error: verdict.reason }, 403)

  const existing = await allCredentials(c.env.DB)
  const options = await generateRegistrationOptions({
    rpName: 'AuthTracker',
    rpID: c.env.RP_ID,
    userName: USER_NAME,
    userID: USER_ID,
    attestationType: 'none',
    excludeCredentials: existing.map((row) => ({ id: row.id, transports: transportsOf(row) })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
  })
  // Remember which device code this ceremony uses. It is only used up in
  // /register/verify, after the passkey checks out.
  await saveChallenge(c.env.DB, options.challenge, 'register', hasOwner ? input.deviceCode! : null)
  attemptSucceeded(c, 'register')
  return c.json(options)
})

auth.post('/register/verify', async (c) => {
  const limited = startAttempt(c, 'register')
  if (limited) return limited
  const body = await readAuthBody(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  const row = await takeChallenge(c.env.DB, body, 'register')
  if (!row) return c.json({ error: 'challenge' }, 400)

  // An owner appeared after these options were given out: the setup secret is no longer enough.
  if (!row.device_code && (await ownerExists(c.env.DB))) return c.json({ error: 'device-code' }, 403)

  let result
  try {
    result = await verifyRegistrationResponse({
      response: body as unknown as RegistrationResponseJSON,
      expectedChallenge: row.challenge,
      expectedOrigin: c.env.RP_ORIGIN,
      expectedRPID: c.env.RP_ID,
      requireUserVerification: true,
    })
  } catch {
    return c.json({ error: 'verification' }, 400)
  }
  if (!result.verified || !result.registrationInfo) return c.json({ error: 'verification' }, 400)

  const { credential } = result.registrationInfo
  const transports = credential.transports ? JSON.stringify(credential.transports) : null
  const createdAt = new Date().toISOString()

  if (row.device_code) {
    if (!(await consumeDeviceCode(c.env.DB, row.device_code))) {
      return c.json({ error: 'device-code' }, 403)
    }
    const inserted = await c.env.DB.prepare(
      'INSERT OR IGNORE INTO credentials (id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?)',
    )
      .bind(credential.id, credential.publicKey, credential.counter, transports, createdAt)
      .run()
    if (inserted.meta.changes === 0) return c.json({ error: 'credential-exists' }, 409)
  } else {
    // Atomically enforce single-first-owner creation so parallel setup requests cannot race.
    const inserted = await c.env.DB.prepare(
      `INSERT INTO credentials (id, public_key, counter, transports, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM credentials)`,
    )
      .bind(credential.id, credential.publicKey, credential.counter, transports, createdAt)
      .run()
    if (inserted.meta.changes === 0) return c.json({ error: 'device-code' }, 403)
  }

  attemptSucceeded(c, 'register')
  await signIn(c)
  return c.json({ ok: true })
})

auth.post('/login/options', async (c) => {
  const limited = checkBlocked(c, 'login') ?? consumeQuota(c, 'login-options', loginOptionsLimiter)
  if (limited) return limited
  const credentials = await allCredentials(c.env.DB)
  if (credentials.length === 0) return c.json({ error: 'no-owner' }, 400)
  const options = await generateAuthenticationOptions({
    rpID: c.env.RP_ID,
    allowCredentials: credentials.map((row) => ({ id: row.id, transports: transportsOf(row) })),
    userVerification: 'required',
  })
  await saveChallenge(c.env.DB, options.challenge, 'login')
  return c.json(options)
})

auth.post('/login/verify', async (c) => {
  const limited = startAttempt(c, 'login')
  if (limited) return limited
  const body = await readAuthBody(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  const row = await takeChallenge(c.env.DB, body, 'login')
  if (!row) return c.json({ error: 'challenge' }, 400)

  if (typeof body.id !== 'string' || !body.id) return c.json({ error: 'unknown-credential' }, 400)
  const stored = await c.env.DB.prepare('SELECT id, public_key, counter, transports FROM credentials WHERE id = ?')
    .bind(body.id)
    .first<CredentialRow>()
  if (!stored) return c.json({ error: 'unknown-credential' }, 400)

  let result
  try {
    result = await verifyAuthenticationResponse({
      response: body as unknown as AuthenticationResponseJSON,
      expectedChallenge: row.challenge,
      expectedOrigin: c.env.RP_ORIGIN,
      expectedRPID: c.env.RP_ID,
      requireUserVerification: true,
      credential: {
        id: stored.id,
        publicKey: new Uint8Array(stored.public_key),
        counter: stored.counter,
        transports: transportsOf(stored),
      },
    })
  } catch {
    return c.json({ error: 'verification' }, 400)
  }
  if (!result.verified) return c.json({ error: 'verification' }, 400)

  // Save the signature counter monotonically; the library rejects a counter that goes backwards (a cloned key).
  await c.env.DB.prepare('UPDATE credentials SET counter = ? WHERE id = ? AND counter <= ?')
    .bind(result.authenticationInfo.newCounter, stored.id, result.authenticationInfo.newCounter)
    .run()
  attemptSucceeded(c, 'login')
  await signIn(c)
  return c.json({ ok: true })
})

auth.post('/device-code', requireAuth, async (c) => {
  return c.json({ code: await createDeviceCode(c.env.DB) })
})

auth.post('/logout', async (c) => {
  await deleteSession(c)
  c.header('Set-Cookie', clearedSessionCookie)
  return c.json({ ok: true })
})

export default auth
