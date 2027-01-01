import type { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import type { Database } from '../server/db'
import type { Env } from './index'

const SESSION_DAYS = 30
const MAX_AGE = SESSION_DAYS * 24 * 60 * 60 // 2592000 seconds

// HttpOnly: page scripts cannot read it. Secure: HTTPS only.
// SameSite=Strict: other sites cannot make the browser send it.
const COOKIE_FLAGS = 'HttpOnly; Secure; SameSite=Strict; Path=/'

export function sessionCookie(token: string): string {
  return `session=${token}; ${COOKIE_FLAGS}; Max-Age=${MAX_AGE}`
}

export const clearedSessionCookie = `session=; ${COOKIE_FLAGS}; Max-Age=0`

// We store only SHA-256(token). If the database leaks, the hashes cannot be
// used as cookies.
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Make a new 30-day session and return the token to put in the cookie.
export async function createSession(db: Database, now = new Date()): Promise<string> {
  const token = randomToken()
  const expires = new Date(now.getTime() + MAX_AGE * 1000)
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now.toISOString()).run() // tidy up old ones
  await db.prepare('INSERT INTO sessions (id, expires_at) VALUES (?, ?)')
    .bind(await hashToken(token), expires.toISOString())
    .run()
  return token
}

// True when the request carries a live session. Expired sessions are deleted.
export async function isSignedIn(c: Context<{ Bindings: Env }>, now = new Date()): Promise<boolean> {
  const token = getCookie(c, 'session')
  if (!token) return false
  const id = await hashToken(token)
  const row = await c.env.DB.prepare('SELECT expires_at FROM sessions WHERE id = ?').bind(id).first<{ expires_at: string }>()
  if (!row) return false
  if (row.expires_at <= now.toISOString()) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run()
    return false
  }
  return true
}

export async function deleteSession(c: Context<{ Bindings: Env }>): Promise<void> {
  const token = getCookie(c, 'session')
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await hashToken(token)).run()
}

// Hono middleware: stop the request with 401 unless the caller is signed in.
export const requireAuth: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!(await isSignedIn(c))) return c.json({ error: 'unauthenticated' }, 401)
  await next()
}
