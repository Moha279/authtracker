import { describe, expect, it } from 'vitest'
import { createViewHistory, parseView, type HistoryLike, type View } from '../../src/web/viewHistory'

// Minimal browser-like history stack for testing viewHistory without a DOM.
function makeHistory() {
  const stack: View[] = [{ tab: 0, id: null }]
  let idx = 0
  const calls: string[] = []
  let onPop: ((state: unknown) => void) | null = null

  const history: HistoryLike = {
    pushState(state) {
      calls.push(`push:${state.tab}:${state.id}`)
      stack.splice(idx + 1)
      stack.push({ ...state })
      idx = stack.length - 1
    },
    replaceState(state) {
      calls.push(`replace:${state.tab}:${state.id}`)
      stack[idx] = { ...state }
    },
    back() {
      calls.push('back')
      if (idx > 0) {
        idx -= 1
        onPop?.(stack[idx])
      }
    },
  }

  return {
    history,
    stack,
    calls,
    setOnPop: (fn: (state: unknown) => void) => { onPop = fn },
    peek: () => stack[idx],
    length: () => stack.length,
    index: () => idx,
    forward() {
      if (idx + 1 < stack.length) {
        idx += 1
        onPop?.(stack[idx])
      }
    },
  }
}

describe('parseView', () => {
  it('accepts valid views and rejects missing or unknown states', () => {
    expect(parseView({ tab: 0, id: null })).toEqual({ tab: 0, id: null })
    expect(parseView({ tab: 1, id: 'abc' })).toEqual({ tab: 1, id: 'abc' })
    expect(parseView(null)).toBeNull()
    expect(parseView(undefined)).toBeNull()
    expect(parseView('bad')).toBeNull()
    expect(parseView({ tab: 2, id: null })).toBeNull()
    expect(parseView({ tab: 0, id: 123 })).toBeNull()
    expect(parseView({ tab: 0, id: '' })).toBeNull()
    expect(parseView({ tab: 0 })).toBeNull()
  })
})

describe('createViewHistory', () => {
  it('replaces state with { tab: 0, id: null } on start', () => {
    const h = makeHistory()
    const applied: View[] = []
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: (v) => applied.push(v) })
    vh.start()
    expect(h.calls).toEqual(['replace:0:null'])
    expect(vh.current()).toEqual({ tab: 0, id: null })
    expect(applied).toEqual([])
  })

  it('pushes when opening a detail or switching tabs, and never pushes the same view twice', () => {
    const h = makeHistory()
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: () => {} })
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.navigate({ tab: 0, id: 'p1' })
    vh.navigate({ tab: 1, id: null })
    vh.navigate({ tab: 1, id: null })
    vh.navigate({ tab: 1, id: 'l1' })
    expect(h.calls).toEqual([
      'replace:0:null',
      'push:0:p1',
      'push:1:null',
      'push:1:l1',
    ])
    expect(h.stack).toEqual([
      { tab: 0, id: null },
      { tab: 0, id: 'p1' },
      { tab: 1, id: null },
      { tab: 1, id: 'l1' },
    ])
  })

  it('replaces instead of pushing when switching detail to detail in the same tab on wide screens', () => {
    const h = makeHistory()
    const vh = createViewHistory({ history: h.history, isWide: () => true, onApply: () => {} })
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.navigate({ tab: 0, id: 'p2' })
    vh.navigate({ tab: 1, id: 'l1' })
    vh.navigate({ tab: 1, id: 'l2' })
    expect(h.calls).toEqual([
      'replace:0:null',
      'push:0:p1',
      'replace:0:p2',
      'push:1:l1',
      'replace:1:l2',
    ])
    expect(h.stack).toEqual([
      { tab: 0, id: null },
      { tab: 0, id: 'p2' },
      { tab: 1, id: 'l2' },
    ])
  })

  it('pushes when switching detail to detail in the same tab on narrow screens', () => {
    const h = makeHistory()
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: () => {} })
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.navigate({ tab: 0, id: 'p2' })
    expect(h.calls).toEqual(['replace:0:null', 'push:0:p1', 'push:0:p2'])
  })

  it('returns to the originating provider when following a login link and going back', () => {
    const h = makeHistory()
    const applied: View[] = []
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: (v) => applied.push(v) })
    h.setOnPop((s) => vh.handlePopState(s))
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.navigate({ tab: 1, id: 'l1' })
    h.history.back()
    expect(vh.current()).toEqual({ tab: 0, id: 'p1' })
    expect(applied).toEqual([{ tab: 0, id: 'p1' }])
  })

  it('in-page back arrow calls history.back() when the previous entry is that tab list', () => {
    const h = makeHistory()
    const applied: View[] = []
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: (v) => applied.push(v) })
    h.setOnPop((s) => vh.handlePopState(s))
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.backToList(0)
    expect(h.calls).toEqual(['replace:0:null', 'push:0:p1', 'back'])
    expect(vh.current()).toEqual({ tab: 0, id: null })
    expect(applied).toEqual([{ tab: 0, id: null }])
  })

  it('in-page back arrow replaces current entry when previous entry is not that tab list', () => {
    const h = makeHistory()
    const applied: View[] = []
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: (v) => applied.push(v) })
    h.setOnPop((s) => vh.handlePopState(s))
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.navigate({ tab: 1, id: 'l1' })
    vh.backToList(1)
    expect(h.calls).toEqual(['replace:0:null', 'push:0:p1', 'push:1:l1', 'replace:1:null'])
    expect(h.stack).toEqual([
      { tab: 0, id: null },
      { tab: 0, id: 'p1' },
      { tab: 1, id: null },
    ])
    expect(applied).toEqual([{ tab: 1, id: null }])
  })

  it('replaces the current entry with the list when the open item is deleted', () => {
    const h = makeHistory()
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: () => {} })
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    // Deleting in the inactive tab must not replace the active tab's entry.
    vh.itemGone(1)
    expect(vh.current()).toEqual({ tab: 0, id: 'p1' })
    vh.itemGone(0)
    expect(vh.current()).toEqual({ tab: 0, id: null })
    expect(h.calls).toEqual(['replace:0:null', 'push:0:p1', 'replace:0:null'])
  })

  it('ignores unknown or missing popstate states', () => {
    const h = makeHistory()
    const applied: View[] = []
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: (v) => applied.push(v) })
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.handlePopState(null)
    vh.handlePopState({ tab: 9, id: null })
    vh.handlePopState({ foo: 'bar' })
    expect(applied).toEqual([])
    expect(vh.current()).toEqual({ tab: 0, id: 'p1' })
  })

  it('never pushes while applying a view from popstate', () => {
    const h = makeHistory()
    let vh!: ReturnType<typeof createViewHistory>
    vh = createViewHistory({
      history: h.history,
      isWide: () => false,
      onApply: (v) => {
        // Simulate tab selection / detail opening calling navigate during popstate.
        vh.navigate({ tab: v.tab, id: null })
        vh.navigate(v)
      },
    })
    h.setOnPop((s) => vh.handlePopState(s))
    vh.start()
    vh.navigate({ tab: 1, id: 'l1' })
    const before = h.calls.length
    h.history.back()
    expect(h.calls.slice(before)).toEqual(['back'])
    expect(vh.current()).toEqual({ tab: 0, id: null })
  })

  it('treats previous entry as unknown after jumping to an untracked popstate entry', () => {
    const h = makeHistory()
    const applied: View[] = []
    const vh = createViewHistory({ history: h.history, isWide: () => false, onApply: (v) => applied.push(v) })
    vh.start()
    vh.navigate({ tab: 0, id: 'p1' })
    vh.handlePopState({ tab: 1, id: 'l9' })
    vh.backToList(1)
    expect(h.calls).toEqual(['replace:0:null', 'push:0:p1', 'replace:1:null'])
    expect(applied).toEqual([{ tab: 1, id: 'l9' }, { tab: 1, id: null }])
  })
})
