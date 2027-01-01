import { ApiError, NetworkError } from './api'

// An error whose text is already written for the person (for example "Wrong vault password").
export class UserMessage extends Error {}

// Turn any error into a sentence a person can act on.
export function friendlyError(e: unknown): string {
  if (e instanceof UserMessage) return e.message
  if (e instanceof NetworkError) return "Can't reach the server. Check your connection and try again."
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'setup-secret': return 'That setup secret is wrong. Check it and try again.'
      case 'device-code': return 'This code is wrong or expired — make a new one on your other device'
      case 'challenge': return 'That took too long. Please try again.'
      case 'verification': return "The passkey couldn't be checked. Please try again."
      case 'invalid-row': return 'One row in the file is not valid (check its name, email and method). Nothing was imported.'
      case 'too-many-rows': return 'That CSV file has too many rows (maximum 5,000).'
      case 'unauthenticated': return 'You are signed out. Unlock with your passkey.'
      case 'too-many-requests': return 'Too many tries. Wait a minute and try again.'
      case 'vault-exists': return 'A vault already exists. Reload the page to unlock it.'
      case 'no-owner': return 'No passkey is set up yet. Reload the page to run first setup.'
      case 'unknown-credential': return 'This passkey is not recognized. Try another device or add this one.'
      case 'credential-exists': return 'This passkey is already registered.'
      case 'different-vault': return 'This backup is from a different vault than the one on this server.'
      case 'stale': return 'This changed on another device — check and try again.'
      case 'too-large':
        return e.status === 413
          ? 'This request is too big to save.'
          : 'This value is too big (max 16 KB).'
      case 'forbidden-origin': return 'Request blocked because the web address does not match the server settings.'
    }
  }
  const name = (e as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'AbortError') return 'Passkey cancelled. Tap the button to try again.'
  if (name === 'InvalidStateError') return 'This device already has a passkey for AuthTracker.'
  if (name === 'SecurityError') return 'Passkeys and encryption require HTTPS (or http://localhost).'
  if (name === 'NotSupportedError') return 'This browser or device does not support passkeys.'
  return 'Something went wrong. Please try again.'
}
