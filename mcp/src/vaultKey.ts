// The vault key for the MCP server. Must derive exactly the same key as src/web/vault.ts,
// so ciphertext made in the app opens here.

const ITERATIONS = 600_000 // same as src/web/vault.ts

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

// PBKDF2-SHA-256 → 32 raw key bytes. The setup command stores these (not the password) in the keyring.
export async function deriveVaultKeyBytes(password: string, saltB64: string): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(saltB64), iterations: ITERATIONS }, material, 256)
  return new Uint8Array(bits)
}

// Turns the raw bytes into a decrypt-only AES key whose bytes can't be read back.
export function importVaultKey(bytes: Uint8Array): Promise<CryptoKey> {
  if (bytes.length !== 32) throw new Error('The vault key must be 32 bytes')
  return crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'AES-GCM' }, false, ['decrypt'])
}
