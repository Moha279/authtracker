// Tiny helpers for building the page without a framework.
import { friendlyError } from './errors'

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
  const parent: Node = el
  for (const child of children) parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
  return el
}

// A paragraph that screen readers announce when its text changes.
export function errorBox(): HTMLParagraphElement {
  return h('p', { class: 'error', role: 'alert' })
}

async function runWithFeedback(button: HTMLButtonElement, error: HTMLElement, task: () => Promise<void>): Promise<void> {
  if (button.disabled) return
  // Save nodes, not textContent, so icons inside buttons survive the working state.
  const saved = [...button.childNodes]
  error.textContent = ''
  button.disabled = true
  button.textContent = 'Working…'
  try {
    await task()
  } catch (e) {
    error.textContent = friendlyError(e)
  } finally {
    button.disabled = false
    button.replaceChildren(...saved)
  }
}

// Run a task when a button is clicked: disable the button meanwhile, and show any error in plain words.
export function onClick(button: HTMLButtonElement, error: HTMLElement, task: () => Promise<void>): void {
  button.addEventListener('click', () => void runWithFeedback(button, error, task))
}

// Run a task when a form is submitted (supports Enter key): disable the submit button and show any error.
export function onSubmit(form: HTMLFormElement, button: HTMLButtonElement, error: HTMLElement, task: () => Promise<void>): void {
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void runWithFeedback(button, error, task)
  })
}

// Close a modal sheet only when the pointer was both pressed and released on the backdrop.
export function closeOnBackdrop(dialog: HTMLDialogElement): void {
  let downOnBackdrop = false
  dialog.addEventListener('pointerdown', (e) => {
    downOnBackdrop = e.target === dialog
  })
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && downOnBackdrop) dialog.close()
    downOnBackdrop = false
  })
}

// Focus the element inside container whose data-focus matches key, without scrolling.
export function focusByKey(container: HTMLElement, key: string): boolean {
  for (const el of container.querySelectorAll<HTMLElement>('[data-focus]')) {
    if (el.dataset.focus === key) {
      el.focus({ preventScroll: true })
      return true
    }
  }
  return false
}

// Repaint a container while keeping keyboard focus on the matching [data-focus] control inside it.
// If that control is gone, focus the fallback element (only when focus was inside container before).
export function preserveFocus(container: HTMLElement, render: () => void, fallback?: () => HTMLElement | null): void {
  const active = document.activeElement
  const hadFocus = active instanceof HTMLElement && container.contains(active)
  const key = hadFocus ? active.dataset.focus : undefined
  render()
  if (!hadFocus) return
  if (key && focusByKey(container, key)) return
  fallback?.()?.focus({ preventScroll: true })
}
