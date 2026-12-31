import { exports } from 'cloudflare:workers'
import { it, expect } from 'vitest'

it('GET /api/health returns { ok: true }', async () => {
  const res = await exports.default.fetch('http://example.com/api/health')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
})
