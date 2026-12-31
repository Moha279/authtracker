import { h } from './dom'
import { renderAccountsTab, type LoginsTab } from './screens/accountsTab'
import { renderKeysTab, type KeysTab } from './screens/keysTab'
import { createViewHistory, type TabIndex } from './viewHistory'

const TABS = ['Keys', 'Logins'] as const

// Shared navigation hooks between tabs.ts and each tab screen.
export interface HistoryHooks {
  onOpen: (id: string) => void
  onBack: () => void
  onItemGone: () => void
  isWide: () => boolean
}

// Two tabs with one panel each. Each panel is filled by its own screen (renderKeysTab / renderAccountsTab).
// Returns the tablist element too so main.ts can place it inside the header.
export function mountTabs(root: HTMLElement, vaultKey: CryptoKey): { tablist: HTMLElement; destroy: () => void } {
  const buttons = TABS.map((name, i) =>
    h('button', { type: 'button', role: 'tab', id: `tab-${i}`, 'aria-controls': `panel-${i}`, class: 'tab' }, name),
  )
  const panels = TABS.map((name, i) =>
    h('section', { role: 'tabpanel', id: `panel-${i}`, 'aria-labelledby': `tab-${i}` }, h('p', { class: 'muted' }, `${name} will appear here.`)),
  )

  const isWide = () => window.matchMedia('(min-width: 900px)').matches
  // Manage list scroll positions ourselves so browser Back never overrides them with 0.
  const prevScrollRestoration = 'scrollRestoration' in window.history ? window.history.scrollRestoration : undefined
  if (prevScrollRestoration !== undefined) window.history.scrollRestoration = 'manual'
  let current: TabIndex = 0
  let logins: LoginsTab | undefined
  let keys: KeysTab | undefined

  function closeOpenSheets() {
    for (const d of document.querySelectorAll('dialog[open]')) {
      if (d instanceof HTMLDialogElement) d.close()
    }
    logins?.closeMenu()
  }

  const history = createViewHistory({
    history: window.history,
    isWide,
    onApply(view) {
      const tabChanged = view.tab !== current
      closeOpenSheets()
      select(view.tab, false, true, view.id !== null)
      const tab = view.tab === 0 ? keys : logins
      if (view.id === null) tab?.showList({ restoreScroll: tabChanged })
      else tab?.show(view.id, { fromHistory: true, waitForRefresh: true })
    },
  })

  function select(index: TabIndex, focus = false, fromHistory = false, skipRefresh = false) {
    const changed = index !== current
    if (changed) {
      (current === 0 ? keys : logins)?.onDeactivate()
      // Coming over from the other tab: fetch fresh data, since it may have changed there.
      if (!skipRefresh) (index === 0 ? keys : logins)?.refresh()
    }
    current = index
    buttons.forEach((b, i) => {
      const active = i === index
      b.setAttribute('aria-selected', String(active))
      b.setAttribute('tabindex', active ? '0' : '-1')
      panels[i].hidden = !active
    })
    if (focus) buttons[index].focus()
    if (changed && !fromHistory && !isWide()) {
      const target = index === 0 ? keys : logins
      if (target?.selectedId() === null) target.restoreListScroll()
      else window.scrollTo(0, 0)
    }
    if (!fromHistory) {
      const id = (index === 0 ? keys : logins)?.selectedId() ?? null
      history.navigate({ tab: index, id })
    }
  }

  const tablist = h('nav', { class: 'tabs', role: 'tablist' }, ...buttons)
  tablist.addEventListener('keydown', (e) => {
    let next = current
    if (e.key === 'ArrowRight') next = ((current + 1) % buttons.length) as TabIndex
    else if (e.key === 'ArrowLeft') next = ((current - 1 + buttons.length) % buttons.length) as TabIndex
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = (buttons.length - 1) as TabIndex
    else return
    e.preventDefault()
    select(next, true)
  })

  buttons.forEach((b, i) => b.addEventListener('click', () => select(i as TabIndex)))
  // The two tabs point at each other: a provider's login opens in Logins, a login's keys open in Keys.
  const keysHooks: HistoryHooks = {
    onOpen: (id) => history.navigate({ tab: 0, id }),
    onBack: () => history.backToList(0),
    onItemGone: () => history.itemGone(0),
    isWide,
  }
  const loginsHooks: HistoryHooks = {
    onOpen: (id) => history.navigate({ tab: 1, id }),
    onBack: () => history.backToList(1),
    onItemGone: () => history.itemGone(1),
    isWide,
  }
  keys = renderKeysTab(
    panels[0],
    vaultKey,
    (loginId) => { select(1, false, true, true); logins?.show(loginId, { waitForRefresh: true }) },
    () => logins?.repaint(), // keys finished loading: refresh the linked-keys list
    keysHooks,
  )
  logins = renderAccountsTab(panels[1], {
    getLinkedProviders: (loginId) => keys!.linkedProviders(loginId),
    openKeys: (providerId) => { select(0, false, true, true); keys?.show(providerId, { waitForRefresh: true }) },
  }, loginsHooks)

  const onPopState = (e: PopStateEvent) => history.handlePopState(e.state)
  window.addEventListener('popstate', onPopState)
  history.start()
  select(0, false, true)

  root.replaceChildren(...panels)
  return {
    tablist,
    destroy: () => {
      window.removeEventListener('popstate', onPopState)
      if (prevScrollRestoration !== undefined) window.history.scrollRestoration = prevScrollRestoration
      keys?.destroy()
      logins?.destroy()
    },
  }
}
