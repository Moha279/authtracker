import { Hono } from 'hono'
import type { Env } from '../index'
import { MAX_CHECK_VALUE, PAYLOAD_TOO_LARGE, isBase64, isCiphertext, isObject, readJson } from '../validate'

const vault = new Hono<{ Bindings: Env }>()

vault.get('/', async (c) => {
  const row = await c.env.DB.prepare('SELECT salt, check_value FROM vault WHERE id = 1').first<{ salt: string; check_value: string }>()
  return c.json(row ? { salt: row.salt, checkValue: row.check_value } : null)
})

// The vault can be set once. After that the salt must never change, or old keys could not be opened.
vault.put('/', async (c) => {
  const body = await readJson(c.req.raw)
  if (body === PAYLOAD_TOO_LARGE) return c.json({ error: 'too-large' }, 413)
  if (!isObject(body) || !isBase64(body.salt) || !isCiphertext(body.checkValue) || body.checkValue.length > MAX_CHECK_VALUE) {
    return c.json({ error: 'invalid' }, 400)
  }

  const result = await c.env.DB.prepare('INSERT OR IGNORE INTO vault (id, salt, check_value) VALUES (1, ?, ?)')
    .bind(body.salt, body.checkValue)
    .run()
  if (result.meta.changes === 0) return c.json({ error: 'vault-exists' }, 409)
  return c.json({ salt: body.salt, checkValue: body.checkValue })
})

export default vault
