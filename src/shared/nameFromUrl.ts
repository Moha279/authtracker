// Two-part endings where the name sits one label further left (bbc.co.uk -> bbc).
const TWO_PART_ENDINGS = [
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
  'com.au', 'co.jp', 'com.br', 'co.nz',
  'co.za', 'co.in', 'co.kr', 'com.mx',
  'com.sg', 'com.tr',
]

// Turns a link like "https://www.netflix.com/login" into "Netflix". Returns '' if it can't.
export function nameFromUrl(input: string): string {
  const text = input.trim()
  if (!text) return ''

  let host: string
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname
  } catch {
    return ''
  }

  const labels = host.replace(/^www\./, '').split('.')
  if (labels.length < 2 || host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return ''

  const lastTwo = labels.slice(-2).join('.')
  const endingSize = TWO_PART_ENDINGS.includes(lastTwo) ? 2 : 1
  const main = labels[labels.length - 1 - endingSize]
  if (!main) return ''

  return main.charAt(0).toUpperCase() + main.slice(1)
}
