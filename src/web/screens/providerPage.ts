// One provider: facts (login, account, dashboard), environment filter, keys grouped by environment.
import { METHOD_LABELS, safeUrl } from '../accounts'
import { copySecret } from '../clipboard'
import { ENV_LABEL, EXPIRY_WARNING_DAYS, KINDS, daysUntil, isPublic, last4, openCredential, validDate } from '../credentials'
import { errorBox, h, onClick } from '../dom'
import { linkedLogin, missingSlots, pageEnvs, plural, templateOf, type OpenProvider } from '../keysData'
import type { AccountRow, CredentialData, EnvTag } from '../../shared/types'
import {
  avatar, emptyState, icon, openCredentialSheet, openDeleteSheet, openEnvCopySheet, openLinkLoginSheet, openReplaceSheet, removeOldKey,
  type Cred, type KeysContext,
} from './credentialSheet'
import { openEditProviderSheet } from './providerSheet'

const COPIED_MS = 1_600
const COPY_TOAST_MS = 4_000

// What the page remembers between repaints.
export interface PageState {
  envFilter: EnvTag | 'all'
  open: Set<string> // credential ids whose details are expanded
}

// "25 Nov 2026" for a YYYY-MM-DD date.
export function fmtDate(iso: string): string {
  if (!validDate(iso)) return iso
  return new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function expiryChip(d: CredentialData): HTMLElement | null {
  if (!validDate(d.expires)) return null
  const days = daysUntil(d.expires, new Date())
  if (days < 0) return h('span', { class: 'chip warn' }, `Expired ${-days}d ago`)
  if (days === 0) return h('span', { class: 'chip warn' }, 'Expires today')
  if (days <= EXPIRY_WARNING_DAYS) return h('span', { class: 'chip warn' }, `Expires in ${days}d`)
  return h('span', { class: 'chip kind' }, `Expires ${fmtDate(d.expires)}`)
}

export function renderProviderPage(
  ctx: KeysContext,
  p: OpenProvider | undefined,
  state: PageState,
  onBack: () => void,
  repaint: () => void,
): HTMLElement {
  if (!p) return emptyState('key', 'Select a provider', 'Pick a provider from the list to view and copy its keys.')
  const tpl = templateOf(p.meta)
  const error = errorBox()

  // ---- Header ----
  const back = h('button', { type: 'button', class: 'iconbtn backbtn', 'aria-label': 'Back to all providers', 'data-focus': 'back' }, icon('back'))
  back.addEventListener('click', onBack)
  const envCopy = h('button', { type: 'button', class: 'btn small', 'data-focus': 'prov-env' }, icon('file'), 'Copy as .env')
  envCopy.addEventListener('click', () => openEnvCopySheet(ctx, p, state.envFilter))
  const add = h('button', { type: 'button', class: 'btn small primary', 'data-focus': 'prov-add' }, icon('plus'), 'Add')
  add.addEventListener('click', () => openCredentialSheet(ctx, p, { env: state.envFilter === 'all' ? undefined : state.envFilter }))
  const edit = h('button', { type: 'button', class: 'btn small', 'aria-label': 'Edit provider', 'data-focus': 'prov-edit' }, 'Edit')
  edit.addEventListener('click', () => openEditProviderSheet(ctx, p))
  const head = h(
    'div',
    { class: 'dhead' },
    h('div', { class: 'dhead-title' }, back, avatar(p.row.name, tpl.color), h('h2', {}, p.row.name)),
    h('div', { class: 'dhead-actions' }, edit, envCopy, add),
  )

  // ---- Facts ----
  const linkButton = () => {
    const b = h('button', { type: 'button', class: 'linkbtn', 'data-focus': 'link-login' }, 'Link a login')
    b.addEventListener('click', () => openLinkLoginSheet(ctx, p))
    return b
  }
  // The email is a button that opens this login in the Logins tab.
  const loginLink = (account: AccountRow) => {
    const b = h('button', { type: 'button', class: 'linkbtn', 'data-focus': 'login-link' }, account.email)
    b.addEventListener('click', () => ctx.openLogin(account.id))
    return b
  }
  const login = linkedLogin(p.meta, ctx.accounts())
  const loginValue =
    login === 'none' ? h('div', { class: 'v' }, h('span', { class: 'muted' }, 'Not linked'), linkButton())
    : login === 'removed' ? h('div', { class: 'v' }, h('span', { class: 'warntext' }, 'Login removed'), linkButton())
    : h('div', { class: 'v' }, icon('user'), loginLink(login), ` · ${login.methods.map((m) => METHOD_LABELS[m]).join(', ')}`)
  const dashboard = safeUrl(p.meta.dashboardUrl || tpl.dashboardUrl)
  const facts = h('div', { class: 'facts' },
    h('div', { class: 'fact' }, h('div', { class: 'k' }, 'Login'), loginValue),
    h('div', { class: 'fact' }, h('div', { class: 'k' }, 'Account / project'), h('div', { class: 'v' }, p.meta.org || '—')),
    ...(dashboard
      ? [h('div', { class: 'fact' }, h('div', { class: 'k' }, 'Dashboard'),
          h('div', { class: 'v' }, h('a', { href: dashboard, target: '_blank', rel: 'noopener noreferrer' }, new URL(dashboard).host, icon('ext'))))]
      : []))

  // ---- Environment filter ----
  const envs = pageEnvs(p)
  if (state.envFilter !== 'all' && !envs.includes(state.envFilter)) state.envFilter = 'all'
  const segs: HTMLElement[] = []
  if (envs.length > 1) {
    const seg = (value: EnvTag | 'all', label: string) => {
      const b = h('button', { type: 'button', class: 'seg', 'aria-pressed': String(state.envFilter === value), 'data-focus': `env:${value}` }, label)
      b.addEventListener('click', () => { state.envFilter = value; repaint() })
      return b
    }
    segs.push(h('div', { class: 'segs', role: 'group', 'aria-label': 'Environment' }, seg('all', 'All'), ...envs.map((e) => seg(e, ENV_LABEL[e]))))
  }

  // ---- One key: label, masked value, Copy, and details when expanded ----
  const credRow = (c: Cred): HTMLElement => {
    const d = c.data
    const open = state.open.has(c.row.id)
    const value = isPublic(d.kind)
      ? h('div', { class: 'val public' }, d.value)
      : h('div', { class: 'val' }, `${d.kind === 'privateKey' ? 'File · ' : ''}•••• ${last4(d.value)}`)

    const keyLabel = d.label || KINDS[d.kind].label
    const copy = h('button', { type: 'button', class: 'btn small copybtn', 'aria-label': `Copy ${keyLabel}`, 'data-focus': `copy:${c.row.id}` }, icon('copy'), 'Copy')
    let resetTimer: ReturnType<typeof setTimeout> | undefined
    copy.addEventListener('click', async () => {
      try {
        // Decrypted now, straight into the clipboard; never kept.
        await copySecret(async () => (await openCredential(ctx.key, c.row.data)).value)
        copy.classList.add('done')
        copy.setAttribute('aria-label', `Copied ${keyLabel}`)
        copy.replaceChildren(icon('check'), 'Copied')
        ctx.toast("Copied. We'll try to clear the clipboard in 60 seconds.", COPY_TOAST_MS)
      } catch {
        copy.setAttribute('aria-label', `Couldn't copy ${keyLabel}`)
        copy.replaceChildren("Couldn't copy")
      }
      clearTimeout(resetTimer)
      resetTimer = setTimeout(() => {
        copy.classList.remove('done')
        copy.setAttribute('aria-label', `Copy ${keyLabel}`)
        copy.replaceChildren(icon('copy'), 'Copy')
      }, COPIED_MS)
    })
    const more = h('button', { type: 'button', class: 'morebtn', 'aria-expanded': String(open), 'aria-label': `Details for ${keyLabel}`, 'data-focus': `more:${c.row.id}` }, icon('chev'))
    more.addEventListener('click', () => {
      if (open) state.open.delete(c.row.id)
      else state.open.add(c.row.id)
      repaint()
    })

    const chips = [expiryChip(d), d.previous ? h('span', { class: 'chip warn' }, 'Old key pending') : null].filter((x) => x !== null)
    const line = h('div', { class: 'line' },
      h('div', { class: 'grow' }, h('div', { class: 'label' }, d.label || KINDS[d.kind].label, ...chips), value),
      h('div', { class: 'tools' }, copy, more))
    if (!open) return h('div', { class: 'cred' }, line)

    const rows: [string, string | HTMLElement][] = [
      ['Type', `${KINDS[d.kind].label}${isPublic(d.kind) ? ' · safe to show' : ' · secret, copy only'}`],
      ['.env name', h('code', {}, d.envName || '—')],
      ['Used in', d.usedIn || '—'],
    ]
    if (d.notes) rows.push(['Notes', d.notes])
    if (d.expires) rows.push(['Expires', fmtDate(d.expires)])
    if (d.rotated) rows.push(['Replaced', fmtDate(d.rotated)])
    const kv = h('dl', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))

    const extra: HTMLElement[] = [kv]
    if (d.previous) {
      const drop = h('button', { type: 'button', class: 'btn small', 'data-focus': `drop:${c.row.id}` }, 'Remove old key')
      onClick(drop, error, () => removeOldKey(ctx, c))
      extra.push(h('div', { class: 'prev' }, icon('refresh'),
        h('span', {}, `Old key •••• ${last4(d.previous.value)} is kept until ${fmtDate(d.previous.deleteBy)}. Revoke it in the dashboard, then remove it here.`), drop))
    }
    const replace = h('button', { type: 'button', class: 'btn small', 'data-focus': `replace:${c.row.id}` }, icon('refresh'), 'Replace key')
    replace.addEventListener('click', () => openReplaceSheet(ctx, c))
    const edit = h('button', { type: 'button', class: 'btn small', 'data-focus': `edit:${c.row.id}` }, 'Edit')
    edit.addEventListener('click', () => openCredentialSheet(ctx, p, { editing: c }))
    const del = h('button', { type: 'button', class: 'btn small danger', 'data-focus': `del:${c.row.id}` }, 'Delete')
    del.addEventListener('click', () => openDeleteSheet(ctx, p, c))
    extra.push(h('div', { class: 'acts' }, replace, edit, del))

    return h('div', { class: 'cred' }, line, h('div', { class: 'extra' }, ...extra))
  }

  // ---- Keys, grouped by environment ----
  const shown = state.envFilter === 'all' ? envs : [state.envFilter]
  const groups = shown.map((env) => {
    const items = p.creds.filter((c) => c.data.env === env)
    const slots = missingSlots(p, env).map((kind) => {
      const b = h('button', { type: 'button', class: 'btn small', 'aria-label': `Add ${KINDS[kind].label}, ${ENV_LABEL[env]}`, 'data-focus': `slot:${env}:${kind}` }, 'Add')
      b.addEventListener('click', () => openCredentialSheet(ctx, p, { kind, env }))
      return h('div', { class: 'addslot' }, icon('plus'), h('span', {}, KINDS[kind].label, ' ', h('span', { class: 'small' }, '(empty)')), b)
    })
    return h('div', { class: 'envgroup' },
      h('div', { class: 'gh' }, h('span', { class: `chip env-${env}` }, ENV_LABEL[env]), h('span', { class: 'count' }, plural(items.length, 'item'))),
      h('div', { class: 'creds' }, ...items.map((c) => credRow(c)), ...slots))
  })
  const empty = groups.length === 0 ? [emptyState('key', 'No keys yet', 'Use Add to save the first key for this provider.')] : []

  return h('div', {}, head, facts, ...segs, error, ...groups, ...empty)
}
