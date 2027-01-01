import { it, expect } from 'vitest'
import { fetchApp } from './helpers'

it('GET /api/health returns { ok: true }', async () => {
  const res = await fetchApp('http://localhost:8787/api/health')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
})
