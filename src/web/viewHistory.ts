// Pure view-history controller for tab/detail navigation (no DOM, so unit tests run in Node).
export type TabIndex = 0 | 1

export interface View {
  tab: TabIndex
  id: string | null
}

export interface HistoryLike {
  pushState: (state: View, unused: string) => void
  replaceState: (state: View, unused: string) => void
  back: () => void
}

export interface ViewHistoryOptions {
  history: HistoryLike
  isWide: () => boolean
  onApply: (view: View) => void
}

export interface ViewHistory {
  start: () => void
  navigate: (view: View) => void
  backToList: (tab: TabIndex) => void
  itemGone: (tab: TabIndex) => void
  handlePopState: (state: unknown) => void
  current: () => View
}

const sameView = (a: View, b: View): boolean => a.tab === b.tab && a.id === b.id

export function parseView(state: unknown): View | null {
  if (typeof state !== 'object' || state === null) return null
  const s = state as Record<string, unknown>
  if (s.tab !== 0 && s.tab !== 1) return null
  if (s.id !== null && (typeof s.id !== 'string' || !s.id)) return null
  return { tab: s.tab, id: s.id }
}

export function createViewHistory({ history, isWide, onApply }: ViewHistoryOptions): ViewHistory {
  let current: View = { tab: 0, id: null }
  let stack: View[] = [current]
  let idx = 0
  let applying = false

  function apply(view: View): void {
    applying = true
    try {
      onApply(view)
    } finally {
      applying = false
    }
  }

  function replaceCurrent(view: View): void {
    history.replaceState(view, '')
    current = view
    stack[idx] = view
  }

  return {
    start() {
      const initial: View = { tab: 0, id: null }
      history.replaceState(initial, '')
      current = initial
      stack = [initial]
      idx = 0
    },

    navigate(view) {
      if (applying || sameView(current, view)) return
      // On wide screens both columns stay visible, so switching details in one tab replaces instead of pushing.
      if (isWide() && current.tab === view.tab && current.id !== null && view.id !== null) {
        replaceCurrent(view)
        return
      }
      history.pushState(view, '')
      stack = stack.slice(0, idx + 1)
      stack.push(view)
      idx = stack.length - 1
      current = view
    },

    backToList(tab) {
      const listView: View = { tab, id: null }
      if (sameView(current, listView)) return
      if (idx > 0 && sameView(stack[idx - 1], listView)) {
        history.back()
        return
      }
      replaceCurrent(listView)
      apply(listView)
    },

    itemGone(tab) {
      if (current.tab === tab && current.id !== null) {
        replaceCurrent({ tab, id: null })
      }
    },

    handlePopState(state) {
      const view = parseView(state)
      if (!view) return
      if (idx > 0 && sameView(stack[idx - 1], view)) idx -= 1
      else if (idx + 1 < stack.length && sameView(stack[idx + 1], view)) idx += 1
      else {
        // Jumped past tracked neighbours, so the entry before this one is unknown.
        stack = [view]
        idx = 0
      }
      current = view
      apply(view)
    },

    current: () => ({ ...current }),
  }
}
