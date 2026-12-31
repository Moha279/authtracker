import { env, exports } from 'cloudflare:workers'
import { createSession } from '../../src/worker/session'

// A valid-looking ciphertext (the server only checks the shape, never decrypts).
export const CIPHERTEXT = 'v1.AAAAAAAAAAAAAAAA.c2VjcmV0'

// Make a real session row and return the Cookie header for it.
export async function signedInCookie(): Promise<string> {
  return `session=${await createSession(env.DB)}`
}

// Call the worker. Pass a cookie to be signed in; pass a string body to send raw (non-JSON) text.
export function call(method: string, path: string, cookie?: string, body?: unknown) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  let payload: string | undefined
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = typeof body === 'string' ? body : JSON.stringify(body)
  }
  return exports.default.fetch(`http://example.com${path}`, { method, headers, body: payload })
}
