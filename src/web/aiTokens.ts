// Small pure helpers for the "Connect AI tool" screen.
export type AccessToken = { id: string; label: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }

const date = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

export const createdText = (t: AccessToken) => `Created ${date(t.createdAt)}`

export function usedText(t: AccessToken): string {
  if (t.revokedAt) return `Revoked ${date(t.revokedAt)}`
  return t.lastUsedAt ? `Last used ${date(t.lastUsedAt)}` : 'Never used'
}

// Newest first (the server sends oldest first).
export const newestFirst = (tokens: AccessToken[]) =>
  [...tokens].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))

export const defaultLabel = (device: string) => `Claude Code on ${device.trim() || 'this computer'}`

export const revokeQuestion = (label: string) => `Revoke ${label}? AI tools using it stop working at once.`
