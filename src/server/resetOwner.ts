import type { Database } from './db'

// Remove passkeys, sessions, device codes, and challenges, and revoke all active AI access tokens.
// Vault, providers, credentials, api_keys, and accounts are untouched. Runs atomically in one batch.
export async function resetOwner(db: Database, now = new Date()): Promise<void> {
  const revokedAt = now.toISOString()
  await db.batch([
    ...['credentials', 'sessions', 'device_codes', 'challenges'].map((t) => db.prepare(`DELETE FROM ${t}`)),
    db.prepare('UPDATE access_tokens SET revoked_at = ? WHERE revoked_at IS NULL').bind(revokedAt),
  ])
}
