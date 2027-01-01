// Copy secrets to the clipboard and try to clear it again after 60 seconds.
const CLIPBOARD_CLEAR_MS = 60_000

let clearTimer: ReturnType<typeof setTimeout> | undefined
let secretOnClipboard = false
let pendingClear = false
let clearGen = 0

function attemptClear(): void {
  if (!secretOnClipboard) return
  if (!navigator.clipboard?.writeText) {
    secretOnClipboard = false
    pendingClear = false
    return
  }
  const gen = clearGen
  navigator.clipboard.writeText('').then(
    () => {
      if (gen === clearGen) {
        secretOnClipboard = false
        pendingClear = false
      }
    },
    () => {
      // Browsers often reject clipboard writes while the tab is unfocused.
      // Keep the flag set so a focus event, Lock now, or Sign out retries the wipe.
      if (gen === clearGen) pendingClear = true
    },
  )
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const retryIfPending = () => {
    if (pendingClear && secretOnClipboard && document.visibilityState === 'visible') attemptClear()
  }
  window.addEventListener('focus', retryIfPending)
  document.addEventListener('visibilitychange', retryIfPending)
}

// Called on sign-out and lock: wipe a secret we copied, if it is still there.
export function clearCopiedSecret(): void {
  clearTimeout(clearTimer)
  clearTimer = undefined
  attemptClear()
}

// `read` decrypts the text. The text goes to the clipboard only: never the page or the console.
export async function copySecret(read: () => Promise<string>): Promise<void> {
  const text = read()
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      // Safari only allows the copy right after a tap, so hand it a promise
      // instead of waiting for the decrypt first.
      const blob = text.then((t) => new Blob([t], { type: 'text/plain' }))
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
    } catch {
      await navigator.clipboard.writeText(await text)
    }
  } else {
    await navigator.clipboard.writeText(await text)
  }
  clearGen++
  secretOnClipboard = true
  pendingClear = false
  clearTimeout(clearTimer) // a newer copy cancels the older clear
  clearTimer = setTimeout(() => {
    clearTimer = undefined
    attemptClear()
  }, CLIPBOARD_CLEAR_MS)
}
