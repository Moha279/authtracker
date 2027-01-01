// "Connect AI tool": make a code for an AI tool, copy it once, and revoke old ones.
import { api, postJson } from '../api'
import { DEFAULT_TOKEN_DAYS } from '../../shared/limits'
import { TOKEN_EXPIRY_OPTIONS, defaultLabel, expiryText, isExpired, newestFirst, revokeQuestion, tokenStatusText, type AccessToken } from '../aiTokens'
import { copySecret } from '../clipboard'
import { closeOnBackdrop, errorBox, h, onClick, onSubmit } from '../dom'
import { UserMessage } from '../errors'

const INTRO = 'This code lets AI tools on this computer read your key names and write .env files. They never see secret values.'

// Opens the sheet. Returns a function that closes it and wipes any code from the page.
export function openAiConnect(returnFocusTo?: HTMLElement): () => void {
  const dialog = h('dialog', { class: 'kt-sheet' })
  const wrap = h('div', { class: 'kt' }, dialog)
  document.body.appendChild(wrap)
  let secretEl: HTMLElement | null = null

  // Runs when the sheet closes: the code must not linger in the page.
  const finish = () => {
    secretEl?.replaceChildren()
    secretEl = null
    dialog.replaceChildren()
    wrap.remove()
    returnFocusTo?.focus({ preventScroll: true })
  }
  dialog.addEventListener('close', finish)
  closeOnBackdrop(dialog)

  const show = (body: HTMLElement) => {
    const heading = body.querySelector('h3')
    if (heading) {
      if (!heading.id) heading.id = 'ai-sheet-title'
      dialog.setAttribute('aria-labelledby', heading.id)
    }
    dialog.replaceChildren(body)
  }
  const closeButton = () => {
    const b = h('button', { type: 'button', class: 'btn' }, 'Close')
    b.addEventListener('click', () => dialog.close())
    return b
  }

  async function showList() {
    secretEl = null
    const label = h('input', { type: 'text', autocomplete: 'off', maxlength: '80', id: 'ai-label' })
    label.value = defaultLabel((navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform || '')
    const expirySelect = h('select', { id: 'ai-expiry' }, ...TOKEN_EXPIRY_OPTIONS.map((opt) => h('option', { value: opt.value }, opt.label)))
    expirySelect.value = String(DEFAULT_TOKEN_DAYS)
    const error = errorBox()
    const create = h('button', { type: 'submit', class: 'btn primary' }, 'Create code')
    const list = h('div', { class: 'list', 'aria-live': 'polite' })
    const form = h('form', { class: 'sheet-body sheet-static', novalidate: '' },
      h('h3', {}, 'Connect AI tool'),
      h('p', { class: 'hint' }, INTRO),
      h('div', { class: 'field' }, h('label', { for: 'ai-label' }, 'Name this code'), label),
      h('div', { class: 'field' }, h('label', { for: 'ai-expiry' }, 'Expires'), expirySelect),
      error,
      h('div', { class: 'foot' }, closeButton(), create),
      h('h3', {}, 'Your codes'),
      list)
    onSubmit(form, create, error, async () => {
      const name = label.value.trim()
      if (!name) throw new UserMessage('Give it a name.')
      const expiresInDays = expirySelect.value === 'never' ? null : Number(expirySelect.value)
      const { token, expiresAt } = await postJson<{ id: string; token: string; expiresAt: string | null }>('/api/access-tokens', { label: name, expiresInDays })
      showCreated(token, expiresAt)
    })
    show(form)
    if (!dialog.open) dialog.showModal()
    try {
      const tokens = newestFirst(await api<AccessToken[]>('/api/access-tokens'))
      list.replaceChildren(...(tokens.length ? tokens.map(row) : [h('p', { class: 'muted' }, 'No codes yet.')]))
    } catch {
      list.replaceChildren(h('p', { class: 'error' }, "Couldn't load your codes."))
    }
  }

  function row(t: AccessToken): HTMLElement {
    const inactive = Boolean(t.revokedAt) || isExpired(t)
    const info = h('div', {}, h('strong', {}, t.label), h('div', { class: 'muted' }, tokenStatusText(t)))
    const item = h('div', { class: inactive ? 'row-actions revoked' : 'row-actions' }, info)
    if (!inactive) {
      const revoke = h('button', { type: 'button', class: 'btn small danger', 'aria-label': `Revoke ${t.label}` }, 'Revoke')
      revoke.addEventListener('click', () => showRevoke(t))
      item.appendChild(revoke)
    }
    return item
  }

  // The in-page confirm, shown in the same sheet.
  function showRevoke(t: AccessToken) {
    const error = errorBox()
    const yes = h('button', { type: 'button', class: 'btn primary danger-fill' }, 'Revoke')
    onClick(yes, error, async () => {
      await api(`/api/access-tokens/${t.id}`, { method: 'DELETE' })
      await showList()
    })
    const back = h('button', { type: 'button', class: 'btn' }, 'Cancel')
    back.addEventListener('click', () => void showList())
    show(h('div', { class: 'sheet-body' },
      h('h3', {}, 'Revoke code'),
      h('p', { class: 'hint' }, revokeQuestion(t.label)),
      error,
      h('div', { class: 'foot' }, back, yes)))
    back.focus({ preventScroll: true })
  }

  // The code is shown here once; Copy uses the clipboard helper (tries to clear after 60 s).
  function showCreated(token: string, expiresAt: string | null) {
    const code = h('pre', { class: 'env' }, token)
    secretEl = code
    const copy = h('button', { type: 'button', class: 'btn primary' }, 'Copy')
    const error = errorBox()
    const status = h('p', { class: 'muted', role: 'status' })
    const expiryNote = expiresAt
      ? `${expiryText(expiresAt)}.`
      : 'Does not expire — revoke it when you stop using it.'
    onClick(copy, error, async () => {
      await copySecret(async () => token)
      status.textContent = "Copied. We'll try to clear it from the clipboard in 1 minute."
    })
    const done = h('button', { type: 'button', class: 'btn' }, 'Done')
    done.addEventListener('click', () => void showList())
    show(h('div', { class: 'sheet-body' },
      h('h3', {}, 'Your new code'),
      h('div', { class: 'warnbox', role: 'alert' }, "You won't see this code again."),
      code,
      h('p', { class: 'hint' }, expiryNote),
      h('p', { class: 'hint' }, 'Next: on your computer run ', h('code', {}, 'npm run mcp:setup'), ' in the AuthTracker folder and paste this code.'),
      error,
      status,
      h('div', { class: 'foot' }, done, copy)))
    copy.focus({ preventScroll: true })
  }

  void showList()
  return () => { if (dialog.open) dialog.close(); else finish() }
}
