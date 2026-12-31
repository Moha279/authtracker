import { it, expect, describe } from 'vitest'
import { canRegister } from '../../src/worker/owner'

const env = { SETUP_SECRET: 'right-secret' }

describe('canRegister', () => {
  it('with no owner, refuses the wrong setup secret', () => {
    const noOwner = { ownerExists: false }
    expect(canRegister(noOwner, { setupSecret: 'wrong' }, env, false)).toEqual({ ok: false, reason: 'setup-secret' })
    expect(canRegister(noOwner, {}, env, false)).toEqual({ ok: false, reason: 'setup-secret' })
  })

  it('with no owner, allows the right setup secret', () => {
    expect(canRegister({ ownerExists: false }, { setupSecret: 'right-secret' }, env, false)).toEqual({ ok: true })
  })

  it('with an owner and no valid device code, refuses even with the right secret', () => {
    const owner = { ownerExists: true }
    expect(canRegister(owner, { setupSecret: 'right-secret' }, env, false)).toEqual({ ok: false, reason: 'device-code' })
    expect(canRegister(owner, { deviceCode: 'ABCDEFGH' }, env, false)).toEqual({ ok: false, reason: 'device-code' })
  })

  it('with an owner and a valid device code, allows', () => {
    expect(canRegister({ ownerExists: true }, { deviceCode: 'ABCDEFGH' }, env, true)).toEqual({ ok: true })
  })
})
