// The Keys tab: provider list on the left (or first on a phone), the chosen provider on the right.
import { api } from '../api'
import { ENV_LABEL, attention, openCredential, openMeta } from '../credentials'
import { closeOnBackdrop, errorBox, focusByKey, h, preserveFocus } from '../dom'
import { friendlyError } from '../errors'
import { envsPresent, hideSecrets, linkedLogin, plural, searchProviders, templateOf, type OpenProvider } from '../keysData'
import type { HistoryHooks } from '../tabs'
import type { AccountRow, CredentialRow, ProviderRow } from '../../shared/types'
import { avatar, emptyState, icon, loadingRows, openAddProviderSheet, type KeysContext } from './credentialSheet'
import { fmtDate, renderProviderPage, type PageState } from './providerPage'

// Pure helpers live in keysData.ts; re-exported here so the tab's logic has one entry point.
export { deleteProviderText, missingSlots, pageEnvs, replaceValue, saveProblem, searchProviders, type OpenProvider } from '../keysData'

const TOAST_MS = 1_800

// Fetch everything and decrypt it in the browser. Records that cannot be decrypted are counted, not shown.
async function loadAll(key: CryptoKey): Promise<{ providers: OpenProvider[]; accounts: AccountRow[]; unreadable: number }> {
  const [providerRows, credentialRows, accounts] = await Promise.all([
    api<ProviderRow[]>('/api/providers'),
    api<CredentialRow[]>('/api/credentials'),
    api<AccountRow[]>('/api/accounts'),
  ])
  let unreadable = 0
  const providers: OpenProvider[] = []
  for (const row of providerRows) {
    try {
      providers.push({ row, meta: await openMeta(key, row.meta), creds: [] })
    } catch {
      unreadable++
    }
  }
  for (const row of credentialRows) {
    const p = providers.find((x) => x.row.id === row.providerId)
    if (!p) continue
    try {
      p.creds.push({ row, data: hideSecrets(await openCredential(key, row.data)) })
    } catch {
      unreadable++
    }
  }
  providers.sort((a, b) => a.row.name.localeCompare(b.row.name, undefined, { sensitivity: 'base' }))
  return { providers, accounts, unreadable }
}

// What tabs.ts can ask of this tab.
export interface KeysTab {
  destroy: () => void
  show: (providerId: string, opts?: { fromHistory?: boolean; waitForRefresh?: boolean }) => void // open one provider
  showList: (opts?: { restoreScroll?: boolean }) => void // return to the list
  selectedId: () => string | null
  onDeactivate: () => void
  restoreListScroll: () => void
  refresh: () => void // fetch the latest (logins may have changed in the other tab)
  linkedProviders: (loginId: string) => { id: string; name: string }[] // providers linked to a login
}

export function renderKeysTab(
  el: HTMLElement,
  vaultKey: CryptoKey,
  openLogin: (loginId: string) => void,
  onLoaded: () => void,
  hooks: HistoryHooks,
): KeysTab {
  let providers: OpenProvider[] = []
  let accounts: AccountRow[] = []
  let unreadable = 0
  let loaded = false
  let selected: string | null = null
  let pendingId: string | null = null
  let lastOpenId: string | null = null
  let listScroll = 0
  let search = ''
  let loadCount = 0
  const page: PageState = { envFilter: 'all', open: new Set() }

  const searchBox = h('input', { type: 'search', placeholder: 'Search providers, keys, projects', 'aria-label': 'Search keys' })
  const addProvider = h('button', { type: 'button', class: 'btn primary block' }, icon('plus'), 'Add provider')
  const error = errorBox()
  const attentionBox = h('div')
  const list = h('div', { class: 'list', 'aria-busy': 'true' }, ...loadingRows())
  const listcol = h('section', { class: 'listcol', 'aria-label': 'Providers' },
    h('div', { class: 'search' }, icon('search'), searchBox),
    h('div', { class: 'kt-actions' }, addProvider),
    error, attentionBox, list)
  const detailcol = h('section', { class: 'detailcol', 'aria-label': 'Provider' })
  const toastEl = h('div', { class: 'toast', role: 'status', hidden: '' })
  const dialog = h('dialog', { class: 'kt-sheet' })
  closeOnBackdrop(dialog)
  // Closing a sheet removes it, so no pasted value stays in the page.
  dialog.addEventListener('close', () => {
    for (const box of dialog.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input')) box.value = ''
    dialog.replaceChildren()
  })
  const root = h('div', { class: 'kt' }, h('div', { class: 'cols' }, listcol, detailcol), toastEl, dialog)

  let toastTimer: ReturnType<typeof setTimeout> | undefined
  function toast(message: string, ms = TOAST_MS) {
    toastEl.textContent = message
    toastEl.hidden = false
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toastEl.hidden = true }, ms)
  }

  // Open a provider (phone: switch to its page). Optionally expand one of its keys.
  function show(providerId: string, opts?: { credentialId?: string; fromHistory?: boolean; waitForRefresh?: boolean }) {
    const exists = providers.some((p) => p.row.id === providerId)
    if (!exists) {
      if (opts?.waitForRefresh || !loaded) {
        if (!root.classList.contains('show-detail')) listScroll = window.scrollY
        pendingId = providerId
        selected = null
        root.classList.add('show-detail')
        paint()
        window.scrollTo(0, 0)
        if (!opts?.fromHistory) hooks.onOpen(providerId)
        void load()
        return
      }
      showList()
      hooks.onItemGone()
      return
    }
    pendingId = null
    if (!root.classList.contains('show-detail')) listScroll = window.scrollY
    if (selected !== providerId) page.envFilter = 'all'
    selected = providerId
    lastOpenId = providerId
    if (opts?.credentialId) page.open.add(opts.credentialId)
    root.classList.add('show-detail')
    paint()
    window.scrollTo(0, 0)
    if (!opts?.fromHistory) hooks.onOpen(providerId)
    if (!hooks.isWide()) detailcol.querySelector<HTMLElement>('.backbtn')?.focus({ preventScroll: true })
    if (opts?.waitForRefresh) void load()
  }

  function showList(opts?: { restoreScroll?: boolean }) {
    pendingId = null
    const wasDetail = root.classList.contains('show-detail')
    const focusLostFromDetail = wasDetail && detailcol.contains(document.activeElement)
    selected = null
    root.classList.remove('show-detail')
    paint()
    if ((wasDetail || opts?.restoreScroll) && !hooks.isWide()) {
      window.scrollTo(0, listScroll)
    }
    if (wasDetail && !hooks.isWide()) {
      const restored = lastOpenId ? focusByKey(list, `prov:${lastOpenId}`) : false
      if (!restored && focusLostFromDetail) searchBox.focus({ preventScroll: true })
    }
  }

  const ctx: KeysContext = {
    key: vaultKey,
    dialog,
    providers: () => providers,
    accounts: () => accounts,
    reload: () => load(),
    show: (providerId, credentialId) => show(providerId, { credentialId }),
    toast,
    openLogin,
  }

  function paintAttention() {
    const items = attention(
      providers.flatMap((p) => p.creds.map((c) => ({ provider: p.row.name, providerId: p.row.id, id: c.row.id, data: c.data }))),
      new Date(),
    )
    preserveFocus(attentionBox, () => {
      if (items.length === 0) { attentionBox.replaceChildren(); return }
      attentionBox.replaceChildren(h('div', { class: 'attention' },
        h('h3', {}, icon('alert'), 'Needs attention'),
        ...items.map((a) => {
          const b = h('button', { type: 'button', 'data-focus': `attn:${a.providerId}:${a.credentialId}` }, h('span', {}, a.label), h('span', { class: 'when' }, a.text.replace(/\d{4}-\d{2}-\d{2}/, fmtDate)))
          b.addEventListener('click', () => show(a.providerId, { credentialId: a.credentialId }))
          return b
        })))
    }, () => searchBox)
  }

  function paintList() {
    if (!loaded) return
    paintAttention()
    const shown = searchProviders(providers, search)
    const note = unreadable > 0 ? [h('p', { class: 'muted small' }, `${plural(unreadable, 'item')} could not be decrypted and are hidden.`)] : []
    preserveFocus(list, () => {
      if (providers.length === 0) {
        list.replaceChildren(emptyState('key', 'No keys yet', 'Use Add provider to save your first key.'), ...note)
        return
      }
      if (shown.length === 0) {
        const clear = h('button', { type: 'button', class: 'btn small' }, 'Clear search')
        clear.addEventListener('click', () => {
          search = ''
          searchBox.value = ''
          paintList()
          searchBox.focus()
        })
        list.replaceChildren(emptyState('search', 'No matches', `No provider matches “${search.trim()}”.`, clear), ...note)
        return
      }
      list.replaceChildren(...shown.map((p) => {
        const login = linkedLogin(p.meta, accounts)
        const envs = envsPresent(p).filter((e) => e !== 'none')
        const b = h('button', { type: 'button', class: 'prov', 'aria-current': String(p.row.id === selected), 'data-focus': `prov:${p.row.id}` },
          avatar(p.row.name, templateOf(p.meta).color),
          h('span', { class: 'meta' },
            h('span', { class: 'name' }, p.row.name),
            h('span', { class: 'sub' }, plural(p.creds.length, 'item') + (typeof login === 'object' ? ` · ${login.email}` : '')),
            ...(envs.length ? [h('span', { class: 'chips' }, ...envs.map((e) => h('span', { class: `chip env-${e}` }, ENV_LABEL[e])))] : [])))
        b.addEventListener('click', () => show(p.row.id))
        return b
      }), ...note)
    })
  }

  function paintPage() {
    if (!loaded && !pendingId) return
    preserveFocus(
      detailcol,
      () => {
        if (pendingId) {
          detailcol.replaceChildren(h('div', { class: 'list', 'aria-busy': 'true' }, ...loadingRows()))
          return
        }
        const p = providers.find((x) => x.row.id === selected)
        detailcol.replaceChildren(renderProviderPage(ctx, p, page, () => hooks.onBack(), paintPage))
      },
      () => detailcol.querySelector<HTMLElement>('[data-focus="prov-add"]') ?? searchBox,
    )
  }

  function paint() {
    paintList()
    paintPage()
  }

  // Newer loads win: an older, slower answer is ignored.
  async function load() {
    const mine = ++loadCount
    try {
      const data = await loadAll(vaultKey)
      if (mine !== loadCount) return
      ;({ providers, accounts, unreadable } = data)
      loaded = true
      list.removeAttribute('aria-busy')
      error.textContent = ''
      if (pendingId) {
        const id = pendingId
        pendingId = null
        if (providers.some((p) => p.row.id === id)) {
          selected = id
          lastOpenId = id
          page.envFilter = 'all'
          root.classList.add('show-detail')
          paint()
          window.scrollTo(0, 0)
          if (!hooks.isWide()) detailcol.querySelector<HTMLElement>('.backbtn')?.focus({ preventScroll: true })
        } else {
          const hadDetailFocus = detailcol.contains(document.activeElement)
          selected = null
          root.classList.remove('show-detail')
          paint()
          if (hadDetailFocus) searchBox.focus({ preventScroll: true })
          hooks.onItemGone()
        }
        onLoaded()
        return
      }
      if (selected && !providers.some((p) => p.row.id === selected)) {
        const hadDetailFocus = detailcol.contains(document.activeElement)
        selected = null
        root.classList.remove('show-detail')
        hooks.onItemGone()
        paint()
        if (hadDetailFocus) searchBox.focus({ preventScroll: true })
        onLoaded()
        return
      }
      paint()
      onLoaded()
    } catch (e) {
      if (mine === loadCount) {
        list.removeAttribute('aria-busy')
        if (!loaded) list.replaceChildren()
        if (pendingId) {
          pendingId = null
          selected = null
          root.classList.remove('show-detail')
          paint()
          hooks.onItemGone()
        }
        error.textContent = friendlyError(e)
      }
    }
  }

  // Back on this tab after using another app or device: fetch the latest.
  const onVisible = () => { if (document.visibilityState === 'visible') void load() }
  document.addEventListener('visibilitychange', onVisible)

  searchBox.addEventListener('input', () => { search = searchBox.value; paintList() })
  addProvider.addEventListener('click', () => openAddProviderSheet(ctx))

  el.replaceChildren(root)
  void load()

  return {
    show: (providerId, opts) => show(providerId, opts),
    showList,
    selectedId: () => selected ?? pendingId,
    onDeactivate: () => {
      pendingId = null
      if (!root.classList.contains('show-detail') && !hooks.isWide()) listScroll = window.scrollY
    },
    restoreListScroll: () => {
      if (!root.classList.contains('show-detail') && !hooks.isWide()) window.scrollTo(0, listScroll)
    },
    refresh: () => void load(),
    linkedProviders: (loginId) => providers.filter((p) => p.meta.loginId === loginId).map((p) => ({ id: p.row.id, name: p.row.name })),
    destroy: () => {
      document.removeEventListener('visibilitychange', onVisible)
      clearTimeout(toastTimer)
      if (dialog.open) dialog.close()
    },
  }
}
