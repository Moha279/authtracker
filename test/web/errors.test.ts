import { describe, expect, it } from 'vitest'
import { ApiError, NetworkError } from '../../src/web/api'
import { UserMessage, friendlyError } from '../../src/web/errors'

describe('friendlyError', () => {
  it('returns UserMessage and NetworkError messages', () => {
    expect(friendlyError(new UserMessage('Custom message'))).toBe('Custom message')
    expect(friendlyError(new NetworkError('offline'))).toMatch(/connection/i)
  })

  it('maps API error codes to clear messages', () => {
    expect(friendlyError(new ApiError(429, 'too-many-requests'))).toMatch(/wait a minute/i)
    expect(friendlyError(new ApiError(409, 'vault-exists'))).toMatch(/already exists/i)
    expect(friendlyError(new ApiError(403, 'forbidden-origin'))).toMatch(/address does not match/i)
    expect(friendlyError(new ApiError(400, 'too-many-rows'))).toMatch(/5,000/i)
    expect(friendlyError(new ApiError(400, 'unknown-credential'))).toMatch(/not recognized/i)
    expect(friendlyError(new ApiError(409, 'credential-exists'))).toMatch(/already registered/i)
    expect(friendlyError(new ApiError(400, 'no-owner'))).toMatch(/first setup/i)
    expect(friendlyError(new ApiError(409, 'stale'))).toBe('This changed on another device — check and try again.')
    expect(friendlyError(new ApiError(400, 'too-large'))).toBe('This value is too big (max 16 KB).')
    expect(friendlyError(new ApiError(413, 'too-large'))).toBe('This request is too big to save.')
  })

  it('maps WebAuthn DOMException names to helpful guidance', () => {
    expect(friendlyError({ name: 'SecurityError' })).toMatch(/HTTPS/i)
    expect(friendlyError({ name: 'NotSupportedError' })).toMatch(/support passkeys/i)
    expect(friendlyError({ name: 'NotAllowedError' })).toMatch(/cancelled/i)
    expect(friendlyError({ name: 'InvalidStateError' })).toMatch(/already has a passkey/i)
  })
})
