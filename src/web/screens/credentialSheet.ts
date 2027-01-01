// The Keys tab sheets: add / edit a key, add a provider, replace a key, link a login,
// copy as .env, and the delete confirm. All of them live in one <dialog>.
import { ApiError, api, postJson } from '../api'
import { copySecret } from '../clipboard'
import { ENV_LABEL, KINDS, MAX_VALUE, detect, envLines, isPublic, last4, openCredential, sealCredential, sealMeta } from '../credentials'
import { errorBox, h, onClick, onSubmit, preserveFocus } from '../dom'
import { UserMessage, friendlyError } from '../errors'
import { OLD_KEY_DAYS, envChoices, envsPresent, kindChoices, replaceValue, saveProblem, templateOf, type OpenProvider } from '../keysData'
import { TEMPLATES } from '../templates'
import { normalizeProvider, providerKey } from '../../shared/providers'
import type { AccountRow, CredentialData, CredentialKind, CredentialRow, EnvTag, ProviderMeta } from '../../shared/types'

export type Cred = OpenProvider['creds'][number]

// What the sheets and the provider page need from the Keys tab.
export interface KeysContext {
  key: CryptoKey
  dialog: HTMLDialogElement
  providers: () => OpenProvider[]
  accounts: () => AccountRow[]
  reload: () => Promise<void>
  show: (providerId: string, credentialId?: string) => void
  toast: (message: string, ms?: number) => void
  openLogin: (loginId: string) => void // jump to a login in the Logins tab
}

// ---- Small building blocks ----

// Line icons (24×24, stroke). Each is a list of SVG shapes.
const ICONS: Record<string, [string, Record<string, string>][]> = {
  search: [['circle', { cx: '11', cy: '11', r: '7' }], ['path', { d: 'm20 20-3.5-3.5' }]],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  copy: [['rect', { x: '9', y: '9', width: '12', height: '12', rx: '2' }], ['path', { d: 'M5 15V5a2 2 0 0 1 2-2h10' }]],
  check: [['path', { d: 'm5 12 5 5 9-10' }]],
  chev: [['path', { d: 'm6 9 6 6 6-6' }]],
  back: [['path', { d: 'm15 18-6-6 6-6' }]],
  ext: [['path', { d: 'M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5' }]],
  alert: [['path', { d: 'M12 3 2 20h20L12 3z' }], ['path', { d: 'M12 10v4M12 17h.01' }]],
  user: [['circle', { cx: '12', cy: '8', r: '4' }], ['path', { d: 'M4 21a8 8 0 0 1 16 0' }]],
  file: [['path', { d: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z' }], ['path', { d: 'M14 3v5h5' }]],
  refresh: [['path', { d: 'M20 11a8 8 0 0 0-14.9-4M4 4v4h4M4 13a8 8 0 0 0 14.9 4M20 20v-4h-4' }]],
  sparkle: [['path', { d: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6' }]],
  gear: [
    ['circle', { cx: '12', cy: '12', r: '3' }],
    ['path', { d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' }],
  ],
  dots: [['circle', { cx: '5', cy: '12', r: '1' }], ['circle', { cx: '12', cy: '12', r: '1' }], ['circle', { cx: '19', cy: '12', r: '1' }]],
  key: [['circle', { cx: '8', cy: '15', r: '4' }], ['path', { d: 'm11 12 10-10M17 6l3 3M14.5 8.5l2 2' }]],
  lock: [['rect', { x: '5', y: '11', width: '14', height: '10', rx: '2' }], ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }]],
  eye: [['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z' }], ['circle', { cx: '12', cy: '12', r: '3' }]],
  eyeOff: [['path', { d: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 4.2A10.4 10.4 0 0 1 12 4c6.5 0 10 8 10 8a17.5 17.5 0 0 1-2.2 3.2M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 8 10 8a10 10 0 0 0 5.4-1.6' }]],
  device: [['rect', { x: '6', y: '3', width: '12', height: '18', rx: '2' }], ['path', { d: 'M12 17h.01' }]],
  download: [['path', { d: 'M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2' }]],
  upload: [['path', { d: 'M12 15V3m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2' }]],
  logout: [['path', { d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9' }]],
}

export type IconName = keyof typeof ICONS

export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'i')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  for (const [tag, attrs] of ICONS[name]) {
    const shape = document.createElementNS(ns, tag)
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v)
    svg.appendChild(shape)
  }
  return svg
}

export function loadingRows(): HTMLElement[] {
  const skel = () => h('div', { class: 'prov skel', 'aria-hidden': 'true' },
    h('span', { class: 'skel-avatar' }),
    h('span', { class: 'meta' }, h('span', { class: 'skel-line' }), h('span', { class: 'skel-line short' })))
  return [h('span', { class: 'sr-only' }, 'Loading'), skel(), skel(), skel()]
}

export function emptyState(iconName: IconName, title: string, help: string, ...actions: HTMLElement[]): HTMLElement {
  return h('div', { class: 'empty-state' },
    h('div', { class: 'empty-icon' }, icon(iconName)),
    h('p', { class: 'empty-title' }, title),
    h('p', { class: 'empty-help' }, help),
    ...(actions.length ? [h('div', { class: 'empty-actions' }, ...actions)] : []))
}

export function avatar(name: string, color: string): HTMLElement {
  const el = h('span', { class: 'avatar', 'aria-hidden': 'true' }, (name.trim()[0] ?? '?').toUpperCase())
  el.style.background = color // set through el.style: the page's CSP blocks style="" attributes
  return el
}

export function field(id: string, label: string, control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, help?: string): HTMLElement {
  control.id = id
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, ...(help ? [h('span', { class: 'help' }, help)] : []))
}

export function textInput(placeholder = '', value = '', type = 'text'): HTMLInputElement {
  const input = h('input', { type, autocomplete: 'off', placeholder })
  input.value = value
  return input
}

// A masked, multi-line box for pasting a secret (masked by CSS, not type=password, so no save prompt).
function secretBox(placeholder: string): HTMLTextAreaElement {
  return h('textarea', { class: 'masked', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', placeholder })
}

// A row of toggle buttons where one is pressed.
function pills<T extends string>(options: T[], label: (o: T) => string, onPick: (o: T) => void, groupLabel: string) {
  const el = h('div', { class: 'pills', role: 'group', 'aria-label': groupLabel })
  const draw = (current: T | '') => {
    preserveFocus(el, () => {
      el.replaceChildren(...options.map((o) => {
        const b = h('button', { type: 'button', class: 'pill', 'aria-pressed': String(o === current), 'data-focus': `pill:${o}` }, label(o))
        b.addEventListener('click', () => onPick(o))
        return b
      }))
    })
  }
  return { el, draw }
}

export function foot(...buttons: HTMLElement[]): HTMLElement {
  return h('div', { class: 'foot' }, ...buttons)
}

export function cancelButton(ctx: KeysContext): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'btn' }, 'Cancel')
  b.addEventListener('click', () => ctx.dialog.close())
  return b
}

export function openSheet(ctx: KeysContext, body: HTMLElement): void {
  const heading = body.querySelector('h3')
  if (heading) {
    if (!heading.id) heading.id = 'kt-sheet-title'
    ctx.dialog.setAttribute('aria-labelledby', heading.id)
    ctx.dialog.removeAttribute('aria-label')
  }
  ctx.dialog.replaceChildren(body)
  if (!ctx.dialog.open) ctx.dialog.showModal()
  body.querySelector<HTMLElement>('textarea, input, select')?.focus()
}

// Saves go through here. When another device changed (409) or deleted (404) the item, the
// sheet's copy is out of date, so retrying it would fail again: close it, reload, re-open the
// provider with the key expanded, and explain in a toast (it survives the repaint).
const STALE_TOAST_MS = 6_000
export async function saving(ctx: KeysContext, target: { providerId: string; credentialId?: string }, task: () => Promise<void>): Promise<void> {
  try {
    await task()
  } catch (e) {
    const problem = saveProblem(e)
    if (!problem) throw e
    if (ctx.dialog.open) ctx.dialog.close()
    await ctx.reload()
    ctx.show(target.providerId, target.credentialId)
    ctx.toast(problem === 'stale' ? friendlyError(e) : 'This was deleted on another device.', STALE_TOAST_MS)
  }
}

function checkSize(value: string, target?: HTMLElement): void {
  if (value.length > MAX_VALUE) {
    target?.focus()
    throw new UserMessage('This value is too big (max 16 KB).')
  }
}

const putCredential = async (ctx: KeysContext, row: CredentialRow, data: CredentialData) =>
  api(`/api/credentials/${row.id}`, { method: 'PUT', body: JSON.stringify({ data: await sealCredential(ctx.key, data), updatedAt: row.updatedAt }) })

export const putMeta = async (ctx: KeysContext, p: OpenProvider, meta: ProviderMeta) =>
  api(`/api/providers/${p.row.id}`, { method: 'PUT', body: JSON.stringify({ meta: await sealMeta(ctx.key, meta), updatedAt: p.row.updatedAt }) })

// ---- Add / edit a key ----

export function openCredentialSheet(ctx: KeysContext, p: OpenProvider, opts: { kind?: CredentialKind; env?: EnvTag; editing?: Cred } = {}): void {
  const { editing } = opts
  const tpl = templateOf(p.meta)
  const choices = envChoices(p)
  const sel: { kind: CredentialKind | ''; env: EnvTag } = {
    kind: editing?.data.kind ?? opts.kind ?? '',
    env: editing?.data.env ?? opts.env ?? choices[0],
  }
  if (!choices.includes(sel.env)) choices.push(sel.env)

  const value = secretBox(editing ? 'Leave empty to keep the current value' : 'Paste key, token, ID, connection string or a whole key file')
  const detected = h('div', { role: 'status' })
  const name = textInput('e.g. Secret key, or Deploy bot token', editing?.data.label)
  const usedIn = textInput('e.g. shop-api · Cloudflare secret', editing?.data.usedIn)
  const expires = textInput('', editing?.data.expires, 'date')
  const envName = textInput('STRIPE_SECRET_KEY', editing?.data.envName)
  envName.spellcheck = false
  const notes = textInput('Scopes, limits, who created it', editing?.data.notes)
  const error = errorBox()

  let allKinds = false
  const kindsEl = h('div', { class: 'pills', role: 'group', 'aria-label': 'What is it?' })
  function drawKinds() {
    preserveFocus(kindsEl, () => {
      const all = Object.keys(KINDS) as CredentialKind[]
      const { shown, hasMore } = allKinds ? { shown: all, hasMore: false } : kindChoices(tpl.slots, sel.kind)
      const btns = shown.map((k) => {
        const b = h('button', { type: 'button', class: 'pill', 'aria-pressed': String(k === sel.kind), 'data-focus': `kind:${k}` }, KINDS[k].label)
        b.addEventListener('click', () => { sel.kind = k; sync() })
        return b
      })
      if (hasMore) {
        const more = h('button', { type: 'button', class: 'pill', 'aria-expanded': 'false', 'data-focus': 'kind:more' }, 'More types')
        more.addEventListener('click', () => {
          const prev = new Set(shown)
          allKinds = true
          drawKinds()
          const firstNew = all.find((k) => !prev.has(k))
          if (firstNew) kindsEl.querySelector<HTMLElement>(`[data-focus="kind:${firstNew}"]`)?.focus({ preventScroll: true })
        })
        btns.push(more)
      }
      kindsEl.replaceChildren(...btns)
    })
  }
  const envs = pills(choices, (e) => ENV_LABEL[e], (e) => { sel.env = e; sync() }, 'Environment')
  function sync() {
    drawKinds()
    envs.draw(sel.env)
    if (sel.kind) {
      name.placeholder = KINDS[sel.kind].label
      envName.placeholder = tpl.envName[sel.kind] || 'MY_KEY'
    }
  }

  // Guess kind and environment from how the value starts. Runs in the browser only.
  value.addEventListener('input', () => {
    const d = detect(value.value)
    if (!d) { detected.replaceChildren(); return }
    sel.kind = d.kind
    if (d.env) {
      if (!choices.includes(d.env)) choices.push(d.env)
      sel.env = d.env
    }
    const what = `${d.provider ? d.provider + ' ' : ''}${KINDS[d.kind].label.toLowerCase()}${d.env && d.env !== 'none' ? ` (${ENV_LABEL[d.env].toLowerCase()})` : ''}`
    detected.replaceChildren(h('div', { class: d.confident ? 'detect' : 'detect maybe' }, icon('sparkle'),
      d.confident ? `Looks like ${what}.` : `Might be ${what}. Check the type below.`))
    sync()
  })

  const save = h('button', { type: 'submit', class: 'btn primary' }, 'Save')
  const more = h('details', { class: 'more' }, h('summary', {}, 'More options'),
    field('kc-used', 'Where is it used?', usedIn),
    field('kc-exp', 'Expires on', expires, "You'll see a warning 30 days before."),
    field('kc-envn', '.env name', envName),
    field('kc-notes', 'Notes', notes))
  if (editing && (editing.data.usedIn || editing.data.expires || editing.data.envName || editing.data.notes)) more.open = true

  const form = h('form', { class: 'sheet-body', novalidate: '' },
    h('h3', {}, editing ? `Edit ${editing.data.label || KINDS[editing.data.kind].label}` : `Add to ${p.row.name}`),
    h('p', { class: 'hint' }, editing ? 'Change any field. Leave the value empty to keep the current one.' : 'Paste the value first. AuthTracker fills in the rest when it recognises it.'),
    field('kc-value', editing ? 'New value (optional)' : 'Value', value, 'Secrets are encrypted on this device before saving. Only the last 4 characters are shown later.'),
    detected,
    h('div', { class: 'field' }, h('span', { class: 'flabel' }, 'What is it?'), kindsEl),
    h('div', { class: 'field' }, h('span', { class: 'flabel' }, 'Environment'), envs.el),
    field('kc-name', 'Name', name),
    more,
    error,
    foot(cancelButton(ctx), save))

  onSubmit(form, save, error, () => saving(ctx, { providerId: p.row.id, credentialId: editing?.row.id }, async () => {
    const raw = value.value.trim()
    if (!editing && !raw) {
      value.focus()
      throw new UserMessage('Paste a value first.')
    }
    checkSize(raw, value)
    const kind = sel.kind || 'other'
    // Editing: start from the full saved record (decrypted now, not kept).
    const base = editing ? await openCredential(ctx.key, editing.row.data) : null
    const data: CredentialData = {
      label: name.value.trim() || KINDS[kind].label,
      kind,
      env: sel.env,
      value: raw || base?.value || '',
      envName: envName.value.trim() || tpl.envName[kind] || '',
      usedIn: usedIn.value.trim(),
      notes: notes.value.trim(),
      expires: expires.value,
      rotated: base?.rotated ?? '',
      previous: base?.previous ?? null,
    }
    if (editing) await putCredential(ctx, editing.row, data)
    else await postJson('/api/credentials', { providerId: p.row.id, data: await sealCredential(ctx.key, data) })
    value.value = ''
    ctx.dialog.close()
    await ctx.reload()
    ctx.toast('Saved')
  }))

  sync()
  openSheet(ctx, form)
}

// ---- Add a provider ----

export function loginSelect(accounts: AccountRow[], current: string | null): HTMLSelectElement {
  const select = h('select', {}, h('option', { value: '' }, 'Not linked'),
    ...[...accounts].sort((a, b) => a.name.localeCompare(b.name)).map((a) => h('option', { value: a.id }, `${a.name} · ${a.email}`)))
  select.value = current && accounts.some((a) => a.id === current) ? current : ''
  return select
}

export function openAddProviderSheet(ctx: KeysContext): void {
  let pick: string | null = null
  const name = textInput('e.g. Resend')
  const login = loginSelect(ctx.accounts(), null)
  const org = textInput('e.g. Org acme · project shop-prod')
  const error = errorBox()

  const grid = h('div', { class: 'tgrid' }, ...Object.keys(TEMPLATES).map((t) => {
    const b = h('button', { type: 'button', class: 'tpl', 'aria-pressed': 'false' }, avatar(t, TEMPLATES[t].color), t)
    b.addEventListener('click', () => {
      pick = t
      for (const other of grid.querySelectorAll('.tpl')) other.setAttribute('aria-pressed', String(other === b))
      name.value = t === 'Custom' ? '' : t
      name.focus()
    })
    return b
  }))

  const create = h('button', { type: 'submit', class: 'btn primary' }, 'Create')
  const form = h('form', { class: 'sheet-body', novalidate: '' },
    h('h3', {}, 'Add provider'),
    h('p', { class: 'hint' }, 'Pick one to get the usual keys as empty slots, or choose Custom.'),
    grid,
    field('ap-name', 'Name', name),
    field('ap-login', 'Login used', login),
    field('ap-org', 'Account / project (optional)', org),
    error,
    foot(cancelButton(ctx), create))

  onSubmit(form, create, error, async () => {
    const providerName = normalizeProvider(name.value)
    if (!providerName) {
      name.focus()
      throw new UserMessage('Give it a name.')
    }
    // Already in the list: open it instead of making a second one.
    const existing = ctx.providers().find((p) => providerKey(p.row.name) === providerKey(providerName))
    if (existing) {
      ctx.dialog.close()
      ctx.show(existing.row.id)
      ctx.toast(`${existing.row.name} is already in your list`)
      return
    }
    const byName = Object.keys(TEMPLATES).find((t) => t.toLowerCase() === providerName.toLowerCase())
    const template = pick && pick !== 'Custom' ? pick : byName ?? 'Custom'
    const meta: ProviderMeta = { template, loginId: login.value || null, org: org.value.trim(), dashboardUrl: TEMPLATES[template].dashboardUrl, notes: '' }
    const row = await postJson<{ id: string }>('/api/providers', { name: providerName, meta: await sealMeta(ctx.key, meta) })
    ctx.dialog.close()
    await ctx.reload()
    ctx.show(row.id)
    ctx.toast('Provider added')
  })

  openSheet(ctx, form)
}

// ---- Link a login ----

export function openLinkLoginSheet(ctx: KeysContext, p: OpenProvider): void {
  const login = loginSelect(ctx.accounts(), p.meta.loginId)
  const error = errorBox()
  const save = h('button', { type: 'submit', class: 'btn primary' }, 'Save')
  const form = h('form', { class: 'sheet-body', novalidate: '' },
    h('h3', {}, `Login for ${p.row.name}`),
    h('p', { class: 'hint' }, 'Which account do you sign in with to manage these keys?'),
    field('ll-login', 'Login used', login),
    error,
    foot(cancelButton(ctx), save))
  onSubmit(form, save, error, () => saving(ctx, { providerId: p.row.id }, async () => {
    await putMeta(ctx, p, { ...p.meta, loginId: login.value || null })
    ctx.dialog.close()
    await ctx.reload()
    ctx.toast('Saved')
  }))
  openSheet(ctx, form)
}

// ---- Replace a key (old one kept for 7 days) ----

export function openReplaceSheet(ctx: KeysContext, c: Cred): void {
  const value = secretBox('Paste the new key')
  const error = errorBox()
  const save = h('button', { type: 'submit', class: 'btn primary' }, 'Replace')
  const form = h('form', { class: 'sheet-body', novalidate: '' },
    h('h3', {}, `Replace ${c.data.label || KINDS[c.data.kind].label}`),
    h('p', { class: 'hint' }, `Paste the new key. The old one (•••• ${last4(c.data.value)}) is kept for ${OLD_KEY_DAYS} days so nothing breaks while you update your apps.`),
    field('rp-value', 'New value', value),
    error,
    foot(cancelButton(ctx), save))
  onSubmit(form, save, error, () => saving(ctx, { providerId: c.row.providerId, credentialId: c.row.id }, async () => {
    const raw = value.value.trim()
    if (!raw) {
      value.focus()
      throw new UserMessage('Paste the new key.')
    }
    checkSize(raw, value)
    const full = await openCredential(ctx.key, c.row.data)
    await putCredential(ctx, c.row, replaceValue(full, raw, new Date()))
    value.value = ''
    ctx.dialog.close()
    await ctx.reload()
    ctx.toast(`Replaced. Old key kept for ${OLD_KEY_DAYS} days`)
  }))
  openSheet(ctx, form)
}

// "Remove old key": forget the previous value after it was revoked at the provider.
export async function removeOldKey(ctx: KeysContext, c: Cred): Promise<void> {
  await saving(ctx, { providerId: c.row.providerId, credentialId: c.row.id }, async () => {
    const full = await openCredential(ctx.key, c.row.data)
    await putCredential(ctx, c.row, { ...full, previous: null })
    await ctx.reload()
    ctx.toast('Old key removed')
  })
}

// ---- Delete confirm ----

export function openDeleteSheet(ctx: KeysContext, p: OpenProvider, c: Cred): void {
  const error = errorBox()
  const del = h('button', { type: 'button', class: 'btn primary danger-fill' }, 'Delete')
  onClick(del, error, async () => {
    try {
      await api(`/api/credentials/${c.row.id}`, { method: 'DELETE' })
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e // 404: already gone
    }
    ctx.dialog.close()
    await ctx.reload()
    ctx.toast('Deleted')
  })
  openSheet(ctx, h('div', { class: 'sheet-body' },
    h('h3', {}, `Delete ${c.data.label || KINDS[c.data.kind].label}?`),
    h('p', { class: 'hint' }, `This removes it from AuthTracker on all your devices. It does not revoke it at ${p.row.name}.`),
    error,
    foot(cancelButton(ctx), del)))
}

// ---- Copy as .env ----

export function openEnvCopySheet(ctx: KeysContext, p: OpenProvider, startEnv: EnvTag | 'all'): void {
  const envs = envsPresent(p)
  if (envs.length === 0) { ctx.toast('Nothing to copy yet'); return }
  let env: EnvTag = startEnv !== 'all' && envs.includes(startEnv) ? startEnv : envs[0]
  // Only items with a usable .env name (envLines skips the others too).
  const items = () => p.creds.filter((c) => c.data.env === env && envLines([c.data]) !== '')

  const body = h('div')
  const error = errorBox()
  const picker = pills(envs, (e) => ENV_LABEL[e], (e) => { env = e; draw() }, 'Environment')
  function draw() {
    picker.draw(env)
    const lines = items().map((c) => `${c.data.envName.trim()}=${isPublic(c.data.kind) ? c.data.value : '•••• ' + last4(c.data.value)}`)
    body.replaceChildren(
      ...(env === 'live' || env === 'prod'
        ? [h('div', { class: 'warnbox' }, icon('alert'), `These are ${ENV_LABEL[env].toLowerCase()} keys. Paste them only into a private file that is in .gitignore.`)]
        : []),
      h('pre', { class: 'env' }, lines.join('\n') || '# Nothing with a .env name in this environment'),
      h('p', { class: 'hint' }, "Real values are copied, masked here. We'll try to clear the clipboard after 60 seconds."),
    )
  }

  const copy = h('button', { type: 'button', class: 'btn primary' }, 'Copy lines')
  onClick(copy, error, async () => {
    const chosen = items()
    if (chosen.length === 0) throw new UserMessage('Nothing with a .env name in this environment.')
    // Decrypt now, straight into the clipboard.
    await copySecret(async () => envLines(await Promise.all(chosen.map((c) => openCredential(ctx.key, c.row.data)))))
    ctx.dialog.close()
    ctx.toast("Copied .env lines. We'll try to clear the clipboard in 60 seconds.", 4_000)
  })

  draw()
  openSheet(ctx, h('div', { class: 'sheet-body' },
    h('h3', {}, `Copy ${p.row.name} as .env`),
    h('div', { class: 'envpick' }, picker.el),
    body,
    error,
    foot(cancelButton(ctx), copy)))
}
