import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { postJson } from '../api'
import { errorBox, h, onSubmit } from '../dom'
import { UserMessage } from '../errors'
import { icon, type IconName } from './credentialSheet'

// Shared centred card layout for sign-in, setup, vault, and startup error screens.
export function showAuthCard(root: HTMLElement, mark: IconName, title: string, ...body: (Node | string)[]): void {
  const card = h(
    'div',
    { class: 'auth-card' },
    h('div', { class: 'auth-mark', 'aria-hidden': 'true' }, icon(mark)),
    h('h1', {}, title),
    ...body,
  )
  root.replaceChildren(h('div', { class: 'auth-wrap' }, card))
  card.querySelector<HTMLInputElement>('input:not([hidden])')?.focus()
}

// Password input with an inside Show/Hide toggle. data-secret lets showUnlock() clear revealed fields too.
export function passwordField(id: string, autocomplete: string): { el: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { type: 'password', id, autocomplete, 'data-secret': '' })
  const toggle = h('button', { type: 'button', class: 'pw-toggle', 'aria-label': 'Show password', 'aria-pressed': 'false' }, icon('eye'))
  toggle.addEventListener('click', () => {
    const show = input.type === 'password'
    input.type = show ? 'text' : 'password'
    toggle.setAttribute('aria-pressed', String(show))
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password')
    toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'))
  })
  return { el: h('div', { class: 'pw-wrap' }, input, toggle), input }
}

// Make a passkey on this device. `proof` is the setup secret (first time) or a device code (later devices).
export async function registerPasskey(proof: { setupSecret: string } | { deviceCode: string }): Promise<void> {
  const optionsJSON = await postJson<PublicKeyCredentialCreationOptionsJSON>('/api/auth/register/options', proof)
  const credential = await startRegistration({ optionsJSON })
  await postJson('/api/auth/register/verify', credential)
}

export async function signInWithPasskey(): Promise<void> {
  const optionsJSON = await postJson<PublicKeyCredentialRequestOptionsJSON>('/api/auth/login/options')
  const credential = await startAuthentication({ optionsJSON })
  await postJson('/api/auth/login/verify', credential)
}

// Screen 1: nobody owns this app yet.
export function setupScreen(root: HTMLElement, done: () => void | Promise<void>): void {
  const { el: secretEl, input: secret } = passwordField('secret', 'off')
  const button = h('button', { type: 'submit', class: 'primary' }, 'Create passkey')
  const error = errorBox()
  const form = h(
    'form',
    { novalidate: '' },
    h('label', { for: 'secret' }, 'Setup secret'),
    secretEl,
    button,
    error,
  )
  onSubmit(form, button, error, async () => {
    const setupSecret = secret.value.trim()
    if (!setupSecret) throw new UserMessage('Enter your setup secret.')
    await registerPasskey({ setupSecret })
    secret.value = ''
    await done()
  })
  showAuthCard(
    root,
    'key',
    'First setup',
    h('p', { class: 'auth-lead' }, 'Enter your setup secret, then create a passkey. The passkey is how you sign in from now on.'),
    form,
  )
}

// Screen 2: the owner exists, this browser is signed out (or locked).
export function unlockScreen(root: HTMLElement, done: () => void | Promise<void>): void {
  const button = h('button', { type: 'submit', class: 'primary' }, 'Unlock with passkey')
  const error = errorBox()
  const form = h('form', { novalidate: '' }, button, error)
  onSubmit(form, button, error, async () => {
    await signInWithPasskey()
    await done()
  })

  const link = h('button', { type: 'button', class: 'link' }, 'Add this device')
  link.addEventListener('click', () => addDeviceScreen(root, done))

  showAuthCard(root, 'lock', 'Unlock AuthTracker', form, h('p', { class: 'auth-foot' }, link))
}

// Add a new device: needs a code made on a device that is already signed in.
function addDeviceScreen(root: HTMLElement, done: () => void | Promise<void>): void {
  const code = h('input', { type: 'text', id: 'code', autocomplete: 'off', autocapitalize: 'characters' })
  const button = h('button', { type: 'submit', class: 'primary' }, 'Create passkey')
  const error = errorBox()
  const form = h(
    'form',
    { novalidate: '' },
    h('label', { for: 'code' }, 'Device code'),
    code,
    button,
    error,
  )
  onSubmit(form, button, error, async () => {
    const deviceCode = code.value.trim()
    if (!deviceCode) throw new UserMessage('Enter the code shown on your other device.')
    await registerPasskey({ deviceCode })
    code.value = ''
    await done()
  })
  const back = h('button', { type: 'button', class: 'link' }, 'Back')
  back.addEventListener('click', () => unlockScreen(root, done))
  showAuthCard(
    root,
    'key',
    'Add this device',
    h('p', { class: 'auth-lead' }, 'On a device where you are already signed in, open the settings menu (top right) and choose "Add a device". Type the code here.'),
    form,
    h('p', { class: 'auth-foot' }, back),
  )
}
