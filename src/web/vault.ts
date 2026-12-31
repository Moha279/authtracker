// Client-side vault: API keys are encrypted here, so the server only ever sees ciphertext.
// Uses the browser's built-in WebCrypto only.

const ITERATIONS = 600_000 // slow on purpose: makes guessing the password expensive
const CHECK_TEXT = 'authtracker-check'
const FORMAT = /^v1\.([A-Za-z0-9+/=]+)\.([A-Za-z0-9+/=]+)$/

// Standard base64 (not base64url) so the server can validate with a simple pattern.
function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}

// Turn the password + salt into an AES key. extractable=false means the raw key bytes can never be read back.
async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptKey(key: CryptoKey, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12)) // fresh random IV every time; never reuse one with the same key
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext))
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(data))}`
}

export async function decryptKey(key: CryptoKey, ciphertext: string): Promise<string> {
  const match = FORMAT.exec(ciphertext)
  if (!match) throw new Error('Could not decrypt: malformed ciphertext')
  try {
    const iv = fromBase64(match[1])
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, fromBase64(match[2]))
    return new TextDecoder().decode(data)
  } catch {
    // AES-GCM checks integrity, so tampering or a wrong key ends up here.
    throw new Error('Could not decrypt: wrong key or corrupted data')
  }
}

export async function createVault(password: string): Promise<{ salt: string; checkValue: string; key: CryptoKey }> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16))
  const key = await deriveKey(password, saltBytes)
  return { salt: toBase64(saltBytes), checkValue: await encryptKey(key, CHECK_TEXT), key }
}

// Returns null for a wrong password (the check value will not decrypt) or a malformed check value.
export async function unlockVault(password: string, salt: string, checkValue: string): Promise<CryptoKey | null> {
  try {
    const key = await deriveKey(password, fromBase64(salt))
    return (await decryptKey(key, checkValue)) === CHECK_TEXT ? key : null
  } catch {
    return null
  }
}

export async function verifyDeviceKey(key: CryptoKey, checkValue: string): Promise<boolean> {
  try {
    return (await decryptKey(key, checkValue)) === CHECK_TEXT
  } catch {
    return false
  }
}

// --- Device key storage: IndexedDB can keep a non-extractable CryptoKey without exposing its bytes. ---

const DB_NAME = 'authtracker'
const STORE = 'vault'
const RECORD_ID = 'device-key'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// Resolves only when the transaction has committed (not just when the request succeeded).
async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = action(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
      tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

export async function saveDeviceKey(key: CryptoKey): Promise<void> {
  await run('readwrite', (s) => s.put({ id: RECORD_ID, key }))
}

export async function loadDeviceKey(): Promise<CryptoKey | null> {
  const record = await run<{ key: CryptoKey } | undefined>('readonly', (s) => s.get(RECORD_ID))
  return record?.key ?? null
}

export async function clearDeviceKey(): Promise<void> {
  await run('readwrite', (s) => s.delete(RECORD_ID))
}
