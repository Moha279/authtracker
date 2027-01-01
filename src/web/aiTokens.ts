// Small pure helpers for the "Connect AI tool" screen.
export type AccessToken = {
  id: string
  label: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
  expiresAt?: string | null
}

export const TOKEN_EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days (recommended)' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never' },
] as const

const date = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

export const createdText = (t: AccessToken) => `Created ${date(t.createdAt)}`

export function usedText(t: AccessToken): string {
  if (t.revokedAt) return `Revoked ${date(t.revokedAt)}`
  return t.lastUsedAt ? `Last used ${date(t.lastUsedAt)}` : 'Never used'
}

export const isExpired = (t: AccessToken, now = new Date()): boolean =>
  Boolean(t.expiresAt && t.expiresAt <= now.toISOString())

export function expiryText(expiresAt: string | null | undefined, now = new Date()): string {
  if (!expiresAt) return 'No expiry'
  return expiresAt <= now.toISOString() ? `Expired ${date(expiresAt)}` : `Expires ${date(expiresAt)}`
}

export function tokenStatusText(t: AccessToken, now = new Date()): string {
  if (t.revokedAt) return `${createdText(t)} · ${usedText(t)}`
  if (isExpired(t, now)) return `${createdText(t)} · ${expiryText(t.expiresAt, now)}`
  return `${createdText(t)} · ${usedText(t)} · ${expiryText(t.expiresAt, now)}`
}

// Newest first (the server sends oldest first).
export const newestFirst = (tokens: AccessToken[]) =>
  [...tokens].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))

export const defaultLabel = (device: string) => `Claude Code on ${device.trim() || 'this computer'}`

export const revokeQuestion = (label: string) => `Revoke ${label}? AI tools using it stop working at once.`
