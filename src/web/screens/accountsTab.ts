import { ApiError, api } from '../api'
import { METHODS, METHOD_LABELS, TFA_LABELS, colorOf, deleteLoginText, exportFileName, filterAccounts, knownEmails, letterOf, safeUrl, stats, toggleMethod, visibleLetters } from '../accounts'
import { closeOnBackdrop, errorBox, focusByKey, h, onClick, onSubmit, preserveFocus } from '../dom'
import { UserMessage, friendlyError } from '../errors'
import { CsvError, parseCsv, toCsv } from '../../shared/csv'
import { nameFromUrl } from '../../shared/nameFromUrl'
import { TFA_TYPES } from '../../shared/types'
import type { AccountRow, SignInMethod, TfaType } from '../../shared/types'
import { saveProblem } from '../keysData'
import type { HistoryHooks } from '../tabs'
import { avatar, emptyState, field, icon, loadingRows } from './credentialSheet'

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024
const TOAST_MS = 1_800
const STALE_TOAST_MS = 6_000

// What tabs.ts gives this tab: the keys linked to a login, and a way to open one of them.
export interface LoginsLinks {
  getLinkedProviders: (loginId: string) => { id: string; name: string }[]
  openKeys: (providerId: string) => void
}

export interface LoginsTab {
  destroy: () => void
  show: (loginId: string, opts?: { fromHistory?: boolean; waitForRefresh?: boolean }) => void // open one login (used by the provider page's login line)
  showList: (opts?: { restoreScroll?: boolean }) => void // return to the list
  selectedId: () => string | null
  onDeactivate: () => void
  restoreListScroll: () => void
  closeMenu: () => void
  refresh: () => void // fetch the latest
  repaint: () => void // redraw the open login (the Keys tab's links may have changed)
}

// Download the list as a CSV file through a temporary link.
function downloadCsv(rows: AccountRow[]): void {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const link = h('a', { href: url, download: exportFileName() })
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5_000)
}

export function renderAccountsTab(el: HTMLElement, links: LoginsLinks, hooks: HistoryHooks): LoginsTab {
  let rows: AccountRow[] = []
  let loaded = false
  let search = ''
  let selected: string | null = null
  let pendingId: string | null = null
  let lastOpenId: string | null = null
  let listScroll = 0
  let loadCount = 0

  const searchBox = h('input', { type: 'search', placeholder: 'Do I have an account at…?', 'aria-label': 'Search logins' })
  const addButton = h('button', { type: 'button', class: 'btn primary' }, icon('plus'), 'Add')
  const menuButton = h('button', { type: 'button', class: 'btn icon', 'aria-label': 'More', 'aria-expanded': 'false' }, icon('dots'))
  const exportButton = h('button', { type: 'button', class: 'menu-item' }, icon('download'), 'Export CSV')
  exportButton.disabled = true // until a load succeeds, so an empty file is never mistaken for a backup
  const importButton = h('button', { type: 'button', class: 'menu-item' }, icon('upload'), 'Import CSV')
  const fileInput = h('input', { type: 'file', accept: '.csv,text/csv', hidden: '', 'aria-label': 'CSV file' })
  const menu = h('div', { class: 'menu', hidden: '' }, exportButton, importButton)
  const statsLine = h('p', { class: 'muted stats' })
  const letters = h('nav', { class: 'letters', 'aria-label': 'Jump to letter', hidden: '' })
  const list = h('div', { class: 'list', 'aria-busy': 'true' }, ...loadingRows())
  const error = errorBox()
  const info = h('p', { class: 'muted', role: 'status' })
  const listcol = h('section', { class: 'listcol', 'aria-label': 'Logins' },
    h('div', { class: 'search' }, icon('search'), searchBox),
    h('div', { class: 'keys-bar settings login-bar' }, addButton, menuButton, menu),
    statsLine, error, info, letters, list)
  const detailcol = h('section', { class: 'detailcol', 'aria-label': 'Login' })
  const toastEl = h('div', { class: 'toast', role: 'status', hidden: '' })
  const dialog = h('dialog', { class: 'kt-sheet' })
  closeOnBackdrop(dialog)
  dialog.addEventListener('close', () => dialog.replaceChildren())
  const root = h('div', { class: 'kt' }, h('div', { class: 'cols' }, listcol, detailcol), toastEl, dialog, fileInput)

  let toastTimer: ReturnType<typeof setTimeout> | undefined
  function toast(message: string, ms = TOAST_MS) {
    toastEl.textContent = message
    toastEl.hidden = false
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toastEl.hidden = true }, ms)
  }

  function closeMenu() {
    if (menu.hidden) return
    menu.hidden = true
    menuButton.setAttribute('aria-expanded', 'false')
  }

  // Open a login (phone: switch to its page).
  function show(loginId: string, opts?: { fromHistory?: boolean; waitForRefresh?: boolean }) {
    const exists = rows.some((r) => r.id === loginId)
    if (!exists) {
      if (opts?.waitForRefresh || !loaded) {
        if (!root.classList.contains('show-detail')) listScroll = window.scrollY
        pendingId = loginId
        selected = null
        root.classList.add('show-detail')
        paintList()
        paintDetail()
        window.scrollTo(0, 0)
        if (!opts?.fromHistory) hooks.onOpen(loginId)
        void load()
        return
      }
      showList()
      hooks.onItemGone()
      return
    }
    pendingId = null
    if (!root.classList.contains('show-detail')) listScroll = window.scrollY
    selected = loginId
    lastOpenId = loginId
    root.classList.add('show-detail')
    paintList()
    paintDetail()
    window.scrollTo(0, 0)
    if (!opts?.fromHistory) hooks.onOpen(loginId)
    if (!hooks.isWide()) detailcol.querySelector<HTMLElement>('.backbtn')?.focus({ preventScroll: true })
    if (opts?.waitForRefresh) void load()
  }

  function showList(opts?: { restoreScroll?: boolean }) {
    pendingId = null
    const wasDetail = root.classList.contains('show-detail')
    const focusLostFromDetail = wasDetail && detailcol.contains(document.activeElement)
    selected = null
    root.classList.remove('show-detail')
    paintList()
    paintDetail()
    if ((wasDetail || opts?.restoreScroll) && !hooks.isWide()) {
      window.scrollTo(0, listScroll)
    }
    if (wasDetail && !hooks.isWide()) {
      const restored = lastOpenId ? focusByKey(list, `login:${lastOpenId}`) : false
      if (!restored && focusLostFromDetail) searchBox.focus({ preventScroll: true })
    }
  }

  function paintList() {
    const s = stats(rows)
    statsLine.textContent = `${s.total} ${s.total === 1 ? 'account' : 'accounts'} · ${s.googlePct}% Google · ${s.withoutTfa} without 2FA`

    const shown = filterAccounts(rows, search)
    const jumpLetters = visibleLetters(shown)
    letters.hidden = jumpLetters.length === 0
    letters.replaceChildren(...jumpLetters.map((letter) => {
      const b = h('button', { type: 'button', class: 'letter' }, letter)
      b.addEventListener('click', () => list.querySelector(`[data-letter="${letter}"]`)?.scrollIntoView({ block: 'start' }))
      return b
    }))

    preserveFocus(list, () => {
      if (rows.length === 0) {
        list.replaceChildren(emptyState('user', 'No logins yet', 'Use Add to record how you sign in to an account.'))
      } else if (shown.length === 0) {
        const query = search.trim()
        const clear = h('button', { type: 'button', class: 'btn small' }, 'Clear search')
        clear.addEventListener('click', () => {
          search = ''
          searchBox.value = ''
          paintList()
          searchBox.focus()
        })
        const addQuery = h('button', { type: 'button', class: 'btn small primary' }, `Add ${query}`)
        addQuery.addEventListener('click', () => openForm(undefined, query))
        list.replaceChildren(emptyState('search', 'No matches', `No account at “${query}” yet.`, clear, addQuery))
      } else {
        const seen = new Set<string>()
        list.replaceChildren(...shown.map((row) => accountRow(row, seen)))
      }
    })
  }

  // The first row of each letter carries data-letter, so the A–Z bar can scroll to it.
  function accountRow(row: AccountRow, seen: Set<string>): HTMLElement {
    const chips = [
      ...row.methods.map((m) => h('span', { class: 'chip kind' }, METHOD_LABELS[m])),
      ...(row.tfa === 'none' ? [h('span', { class: 'chip warn' }, TFA_LABELS.none)] : []),
    ]
    const button = h('button', { type: 'button', class: 'prov', 'aria-current': String(row.id === selected), 'data-focus': `login:${row.id}` },
      avatar(row.name, colorOf(row.name)),
      h('span', { class: 'meta' },
        h('span', { class: 'name' }, row.name),
        h('span', { class: 'sub' }, row.email),
        h('span', { class: 'chips' }, ...chips)))
    button.addEventListener('click', () => show(row.id))
    const letter = letterOf(row.name)
    if (!seen.has(letter)) {
      seen.add(letter)
      button.setAttribute('data-letter', letter)
    }
    return button
  }

  function fact(label: string, ...value: (Node | string)[]): HTMLElement {
    return h('div', { class: 'fact' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, ...value))
  }

  function paintDetail() {
    preserveFocus(
      detailcol,
      () => {
        if (pendingId) {
          detailcol.replaceChildren(h('div', { class: 'list', 'aria-busy': 'true' }, ...loadingRows()))
          return
        }
        const row = rows.find((r) => r.id === selected)
        if (!row) {
          detailcol.replaceChildren(emptyState('user', 'Select a login', 'Pick a login from the list to see its details.'))
          return
        }
        const backButton = h('button', { type: 'button', class: 'iconbtn backbtn', 'aria-label': 'Back to all logins', 'data-focus': 'back' }, icon('back'))
        backButton.addEventListener('click', () => hooks.onBack())
        const target = safeUrl(row.url)
        const open = h('button', { type: 'button', class: 'btn small', 'data-focus': 'login-open' }, icon('ext'), 'Open site')
        open.disabled = !target
        open.addEventListener('click', () => { if (target) window.open(target, '_blank', 'noopener,noreferrer') })
        const copy = h('button', { type: 'button', class: 'btn small', 'data-focus': 'login-copy' }, icon('copy'), 'Copy email')
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(row.email)
            toast('Email copied')
          } catch {
            toast("Couldn't copy")
          }
        })
        const edit = h('button', { type: 'button', class: 'btn small', 'data-focus': 'login-edit' }, 'Edit')
        edit.addEventListener('click', () => openForm(row))
        const del = h('button', { type: 'button', class: 'btn small danger', 'data-focus': 'login-del' }, 'Delete')
        del.addEventListener('click', () => openDeleteLoginSheet(row))
        const head = h(
          'div',
          { class: 'dhead' },
          h('div', { class: 'dhead-title' }, backButton, avatar(row.name, colorOf(row.name)), h('h2', {}, row.name)),
          h('div', { class: 'dhead-actions grid-2' }, open, copy, edit, del),
        )

        const recovery = row.recoveryLocation.trim()
          ? row.recoveryLocation
          : h('span', { class: 'warntext' }, 'Not written down')
        const facts = h('div', { class: 'facts' },
          fact('Email', row.email),
          fact('Sign in with', row.methods.map((m) => METHOD_LABELS[m]).join(' or ')),
          fact('2FA', h('span', { class: row.tfa === 'none' ? 'warntext' : '' }, TFA_LABELS[row.tfa])),
          fact('Recovery codes are', recovery),
          ...(row.workspace ? [fact('Workspace', row.workspace)] : []),
          ...(row.billing ? [fact('Billing', row.billing)] : []))

        const keyRows = links.getLinkedProviders(row.id).map((p) => {
          const b = h('button', { type: 'button', class: 'btn small' }, 'Open keys')
          b.addEventListener('click', () => links.openKeys(p.id))
          return h('div', { class: 'addslot' }, avatar(p.name, colorOf(p.name)), h('span', { class: 'plain' }, p.name), b)
        })
        const keys = h('div', { class: 'envgroup' },
          h('div', { class: 'gh' }, h('b', {}, 'Keys from this account')),
          h('div', { class: 'creds' }, ...(keyRows.length ? keyRows : [h('div', { class: 'addslot' }, 'No keys linked to this login.')])))

        detailcol.replaceChildren(head, facts, keys)
      },
      () => detailcol.querySelector<HTMLElement>('[data-focus="login-edit"]') ?? searchBox,
    )
  }

  function showSheet(body: HTMLElement) {
    const heading = body.querySelector('h3')
    if (heading) {
      if (!heading.id) heading.id = 'login-sheet-title'
      dialog.setAttribute('aria-labelledby', heading.id)
    }
    dialog.replaceChildren(body)
    if (!dialog.open) dialog.showModal()
  }

  function openDeleteLoginSheet(row: AccountRow) {
    const linkedCount = links.getLinkedProviders(row.id).length
    const sheetError = errorBox()
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel')
    cancel.addEventListener('click', () => dialog.close())
    const confirm = h('button', { type: 'button', class: 'btn primary danger-fill' }, 'Delete')
    onClick(confirm, sheetError, async () => {
      try {
        await api(`/api/accounts/${row.id}`, { method: 'DELETE' })
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e // 404: already gone
      }
      dialog.close()
      const hadDetailFocus = detailcol.contains(document.activeElement)
      selected = null
      root.classList.remove('show-detail')
      hooks.onItemGone()
      if (hadDetailFocus) searchBox.focus({ preventScroll: true })
      await load()
      toast(`${row.name} deleted`)
    })
    showSheet(h('div', { class: 'sheet-body' },
      h('h3', {}, `Delete ${row.name}?`),
      h('p', { class: 'hint' }, deleteLoginText(row.name, linkedCount)),
      sheetError,
      h('div', { class: 'foot' }, cancel, confirm)))
    cancel.focus({ preventScroll: true })
  }

  // The Add / Edit sheet. Pass a row to edit it.
  function openForm(editing?: AccountRow, initialName = '') {
    let methods: SignInMethod[] = editing ? [...editing.methods] : ['google']
    const linkInput = h('input', { type: 'text', autocomplete: 'off', placeholder: 'https://www.netflix.com' })
    const nameInput = h('input', { type: 'text', autocomplete: 'off' })
    const emailInput = h('input', { type: 'email', autocomplete: 'off' })
    const tfaSelect = h('select', {}, ...TFA_TYPES.map((t) => h('option', { value: t }, TFA_LABELS[t])))
    const recoveryInput = h('input', { type: 'text', autocomplete: 'off', placeholder: 'e.g. Password manager, safe at home' })
    const workspaceInput = h('input', { type: 'text', autocomplete: 'off' })
    const billingInput = h('input', { type: 'text', autocomplete: 'off', placeholder: 'e.g. Visa ending 4242, monthly' })
    linkInput.value = editing?.url ?? ''
    nameInput.value = editing?.name ?? initialName
    emailInput.value = editing?.email ?? ''
    tfaSelect.value = editing?.tfa ?? 'unknown'
    recoveryInput.value = editing?.recoveryLocation ?? ''
    workspaceInput.value = editing?.workspace ?? ''
    billingInput.value = editing?.billing ?? ''
    const sheetError = errorBox()

    function fillName() {
      if (!nameInput.value.trim()) nameInput.value = nameFromUrl(linkInput.value)
    }
    linkInput.addEventListener('blur', fillName)
    linkInput.addEventListener('paste', () => setTimeout(fillName)) // wait until the pasted text is in the field

    const emailChips = knownEmails(rows).map((email) => {
      const b = h('button', { type: 'button', class: 'chip kind' }, email)
      b.addEventListener('click', () => { emailInput.value = email })
      return b
    })

    const methodButtons = METHODS.map((m) => {
      const b = h('button', { type: 'button', class: 'pill' }, METHOD_LABELS[m])
      b.addEventListener('click', () => { methods = toggleMethod(methods, m); paintMethods() })
      return [m, b] as const
    })
    function paintMethods() {
      for (const [m, b] of methodButtons) b.setAttribute('aria-pressed', String(methods.includes(m)))
    }
    paintMethods()

    const save = h('button', { type: 'submit', class: 'btn primary' }, 'Save')
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel')
    cancel.addEventListener('click', () => dialog.close())

    const form = h(
      'form',
      { class: 'sheet-body', novalidate: '' },
      h('h3', {}, editing ? 'Edit login' : 'Add a login'),
      h('p', { class: 'hint' }, 'Logins are stored in plain text so they stay searchable — never save passwords or actual recovery codes here.'),
      field('account-link', 'Website link', linkInput),
      field('account-name', 'Name', nameInput),
      field('account-email', 'Email', emailInput),
      ...(emailChips.length ? [h('div', { class: 'chips email-chips' }, ...emailChips)] : []),
      h('div', { class: 'field' }, h('span', { class: 'flabel' }, 'Sign in with'), h('div', { class: 'pills', role: 'group', 'aria-label': 'Sign in with' }, ...methodButtons.map(([, b]) => b))),
      h('details', { class: 'more' },
        h('summary', {}, 'More options'),
        field('account-tfa', '2FA', tfaSelect),
        field('account-recovery', 'Recovery codes are kept', recoveryInput),
        field('account-workspace', 'Workspace', workspaceInput),
        field('account-billing', 'Billing', billingInput)),
      sheetError,
      h('div', { class: 'foot' }, cancel, save),
    )

    onSubmit(form, save, sheetError, async () => {
      fillName()
      const name = nameInput.value.trim()
      const email = emailInput.value.trim()
      if (!name) {
        nameInput.focus()
        throw new UserMessage('Add a name, or paste the website link.')
      }
      if (!email) {
        emailInput.focus()
        throw new UserMessage('Add the email you sign in with.')
      }
      const payload = {
        name, url: linkInput.value.trim(), email, method: methods[0], methods,
        tfa: tfaSelect.value as TfaType,
        recoveryLocation: recoveryInput.value.trim(), workspace: workspaceInput.value.trim(), billing: billingInput.value.trim(),
      }
      if (editing) {
        try {
          await api(`/api/accounts/${editing.id}`, { method: 'PUT', body: JSON.stringify({ ...payload, updatedAt: editing.updatedAt }) })
        } catch (e) {
          // Changed (409) or deleted (404) on another device: this sheet is out of date, so
          // close it, fetch the latest, show that login and say why.
          const problem = saveProblem(e)
          if (!problem) throw e
          dialog.close()
          await load()
          if (problem === 'stale') show(editing.id)
          toast(problem === 'stale' ? friendlyError(e) : 'This was deleted on another device.', STALE_TOAST_MS)
          return
        }
        dialog.close()
        await load()
        toast('Saved')
      } else {
        const created = await api<AccountRow>('/api/accounts', { method: 'POST', body: JSON.stringify(payload) })
        dialog.close()
        await load()
        show(created.id)
        toast('Login added')
      }
    })

    showSheet(form)
    nameInput.focus()
  }

  async function importFile(file: File) {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      error.textContent = 'That file is too large (maximum 5 MB).'
      return
    }
    importButton.disabled = true
    info.textContent = 'Importing…'
    try {
      const parsed = parseCsv(await file.text())
      const result = await api<{ created: number; updated: number }>('/api/accounts/import', {
        method: 'POST', body: JSON.stringify(parsed),
      })
      info.textContent = `${result.created} added, ${result.updated} updated`
      await load()
    } catch (e) {
      info.textContent = ''
      error.textContent = e instanceof CsvError ? e.message : friendlyError(e)
    } finally {
      importButton.disabled = false
    }
  }

  async function load() {
    const mine = ++loadCount
    try {
      const data = await api<AccountRow[]>('/api/accounts')
      if (mine !== loadCount) return
      rows = data
      loaded = true
      list.removeAttribute('aria-busy')
      error.textContent = ''
      exportButton.disabled = false
      if (pendingId) {
        const id = pendingId
        pendingId = null
        if (rows.some((r) => r.id === id)) {
          selected = id
          lastOpenId = id
          root.classList.add('show-detail')
          paintList()
          paintDetail()
          window.scrollTo(0, 0)
          if (!hooks.isWide()) detailcol.querySelector<HTMLElement>('.backbtn')?.focus({ preventScroll: true })
        } else {
          const hadDetailFocus = detailcol.contains(document.activeElement)
          selected = null
          root.classList.remove('show-detail')
          paintList()
          paintDetail()
          if (hadDetailFocus) searchBox.focus({ preventScroll: true })
          hooks.onItemGone()
        }
        return
      }
      if (selected && !rows.some((r) => r.id === selected)) {
        const hadDetailFocus = detailcol.contains(document.activeElement)
        selected = null
        root.classList.remove('show-detail')
        hooks.onItemGone()
        paintList()
        paintDetail()
        if (hadDetailFocus) searchBox.focus({ preventScroll: true })
        return
      }
      paintList()
      paintDetail()
    } catch (e) {
      if (mine !== loadCount) return
      list.removeAttribute('aria-busy')
      if (!loaded) list.replaceChildren()
      if (pendingId) {
        pendingId = null
        selected = null
        root.classList.remove('show-detail')
        paintList()
        paintDetail()
        hooks.onItemGone()
      }
      error.textContent = friendlyError(e)
    }
  }

  searchBox.addEventListener('input', () => { search = searchBox.value; paintList() })
  addButton.addEventListener('click', () => openForm())
  menuButton.addEventListener('click', () => {
    if (menu.hidden) {
      menu.hidden = false
      menuButton.setAttribute('aria-expanded', 'true')
    } else {
      closeMenu()
    }
  })
  exportButton.addEventListener('click', () => { closeMenu(); downloadCsv(rows) })
  importButton.addEventListener('click', () => { closeMenu(); fileInput.click() })
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    error.textContent = ''
    info.textContent = ''
    if (file) void importFile(file)
  })

  const onDocPointer = (e: PointerEvent) => {
    const target = e.target as Node
    if (!menu.hidden && target !== menuButton && !menu.contains(target)) closeMenu()
  }
  const onDocKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !menu.hidden) {
      closeMenu()
      menuButton.focus()
    }
  }
  // Back on this tab after using another app or device: fetch the latest.
  const onVisible = () => { if (document.visibilityState === 'visible') void load() }
  document.addEventListener('visibilitychange', onVisible)
  document.addEventListener('pointerdown', onDocPointer)
  document.addEventListener('keydown', onDocKey)

  el.replaceChildren(root)
  paintDetail()
  void load()

  return {
    show,
    showList,
    selectedId: () => selected ?? pendingId,
    onDeactivate: () => {
      pendingId = null
      if (!root.classList.contains('show-detail') && !hooks.isWide()) listScroll = window.scrollY
    },
    restoreListScroll: () => {
      if (!root.classList.contains('show-detail') && !hooks.isWide()) window.scrollTo(0, listScroll)
    },
    closeMenu,
    refresh: () => void load(),
    repaint: () => paintDetail(),
    destroy: () => {
      document.removeEventListener('visibilitychange', onVisible)
      document.removeEventListener('pointerdown', onDocPointer)
      document.removeEventListener('keydown', onDocKey)
      clearTimeout(toastTimer)
    },
  }
}
