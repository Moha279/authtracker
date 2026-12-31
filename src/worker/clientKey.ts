import type { Context } from 'hono'

// An IPv6 user owns a whole /64 block, so we count the block, not the single address
// (otherwise a stranger could rotate through billions of addresses). IPv4 is unchanged.
export function normalizeIp(ip: string): string {
  const raw = ip.split('%')[0].toLowerCase()
  if (!raw.includes(':')) return raw
  const mapped = raw.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return mapped[1]
  const parts = raw.split('::')
  if (parts.length > 2) return raw
  const head = parts[0] ? parts[0].split(':') : []
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : []
  const missing = 8 - head.length - tail.length
  if ((parts.length === 1 && missing !== 0) || missing < 0) return raw
  const groups = [...head, ...Array<string>(parts.length === 2 ? missing : 0).fill('0'), ...tail]
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return raw
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`
}

// Who is calling? Used to count failed sign-ins per client instead of for everyone together.
// - On Cloudflare, only CF-Connecting-IP is trusted (Cloudflare sets it; callers cannot fake it).
// - On Node there is no Cloudflare, so src/server/runtime.ts deletes any incoming copy of
//   x-authtracker-client, sets it to the real socket address, and sets TRUST_CLIENT_HEADER.
//   In that mode CF-Connecting-IP is ignored, because anyone could send it.
export function clientKey(c: Context): string {
  const trustSocket = Boolean((c.env as { TRUST_CLIENT_HEADER?: string } | undefined)?.TRUST_CLIENT_HEADER)
  const value = trustSocket ? c.req.header('x-authtracker-client') : c.req.header('cf-connecting-ip')
  return value?.trim() ? normalizeIp(value.trim()) : 'unknown'
}
