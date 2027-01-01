import path from 'node:path'
import app, { type Env } from '../../src/api/index'
import { createSession } from '../../src/api/session'
import { openDatabase } from '../../src/server/db'

const db = openDatabase(':memory:')
db.migrate(path.resolve(import.meta.dirname, '../../migrations'))

export const env: Env = {
  DB: db,
  ASSETS: { fetch: async () => new Response('page') },
  SETUP_SECRET: 'test-setup-secret',
  RP_ID: 'localhost',
  RP_ORIGIN: 'http://localhost:8787',
}

// A valid-looking ciphertext (the server only checks the shape, never decrypts).
export const CIPHERTEXT = 'v1.AAAAAAAAAAAAAAAA.c2VjcmV0'

export function fetchApp(input: string | URL | Request, init?: RequestInit): Response | Promise<Response> {
  return app.fetch(new Request(input, init), env)
}

// Make a real session row and return the Cookie header for it.
export async function signedInCookie(): Promise<string> {
  return `session=${await createSession(env.DB)}`
}

// Call the API. Pass a cookie to be signed in; pass a string body to send raw (non-JSON) text.
export function call(method: string, routePath: string, cookie?: string, body?: unknown) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  let payload: string | undefined
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = typeof body === 'string' ? body : JSON.stringify(body)
  }
  return fetchApp(`http://localhost:8787${routePath}`, { method, headers, body: payload })
}
