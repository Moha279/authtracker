// Copy secrets to the clipboard and clear it again after 60 seconds.
const CLIPBOARD_CLEAR_MS = 60_000

let clearTimer: ReturnType<typeof setTimeout> | undefined
let secretOnClipboard = false

// Called on sign-out and lock: wipe a secret we copied, if it is still there.
export function clearCopiedSecret(): void {
  clearTimeout(clearTimer)
  clearTimer = undefined
  if (secretOnClipboard) {
    secretOnClipboard = false
    navigator.clipboard?.writeText('').catch(() => {})
  }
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
  secretOnClipboard = true
  clearTimeout(clearTimer) // a newer copy cancels the older clear
  clearTimer = setTimeout(() => {
    secretOnClipboard = false
    navigator.clipboard?.writeText('').catch(() => {})
  }, CLIPBOARD_CLEAR_MS)
}
