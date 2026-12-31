import { describe, expect, it } from 'vitest'
import { TFA_LABELS, colorOf, deleteLoginText, exportFileName, filterAccounts, knownEmails, letterIndex, safeUrl, stats, toggleMethod, visibleLetters } from '../../src/web/accounts'
import { TEMPLATES } from '../../src/web/templates'
import type { AccountRow, SignInMethod } from '../../src/shared/types'

const row = (name: string, method: SignInMethod = 'google', email = 'me@example.com', url = ''): AccountRow => ({
  id: name, name, url, email, method, methods: [method], tfa: 'unknown', recoveryLocation: '', workspace: '', billing: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})

describe('stats', () => {
  it('counts accounts, Google share and passkeys', () => {
    const rows = [row('A'), row('B'), row('C'), row('D', 'passkey'), row('E', 'email')]
    expect(stats(rows)).toEqual({ total: 5, googlePct: 60, passkeys: 1, withoutTfa: 0 })
  })
  it('is 0% Google when empty', () => {
    expect(stats([])).toEqual({ total: 0, googlePct: 0, passkeys: 0, withoutTfa: 0 })
  })
  it('counts accounts whose 2FA is none (not "unknown")', () => {
    const rows = [{ ...row('A'), tfa: 'none' as const }, { ...row('B'), tfa: 'app' as const }, row('C')]
    expect(stats(rows).withoutTfa).toBe(1)
  })
  it('counts Google when it is one of several methods', () => {
    expect(stats([{ ...row('A', 'email'), methods: ['email', 'google'] }]).googlePct).toBe(100)
  })
})

describe('filterAccounts', () => {
  const rows = [row('Netflix', 'google', 'a@x.com', 'https://netflix.com'), row('GitHub', 'github', 'dev@y.com', 'https://github.com')]
  it('matches the name without case', () => {
    expect(filterAccounts(rows, 'netf').map((r) => r.name)).toEqual(['Netflix'])
  })
  it('matches the url and the email', () => {
    expect(filterAccounts(rows, 'github.com').map((r) => r.name)).toEqual(['GitHub'])
    expect(filterAccounts(rows, 'DEV@').map((r) => r.name)).toEqual(['GitHub'])
  })
  it('matches the workspace', () => {
    const withSpace = [{ ...row('Slack'), workspace: 'Acme Labs' }, row('Other')]
    expect(filterAccounts(withSpace, 'acme').map((r) => r.name)).toEqual(['Slack'])
  })
  it('returns everything for an empty search', () => {
    expect(filterAccounts(rows, '  ')).toHaveLength(2)
  })
})

describe('letterIndex', () => {
  it('lists first letters and groups non-letters under #', () => {
    expect(letterIndex([row('1Password'), row('amazon'), row('Apple')])).toEqual(['#', 'A'])
  })
})

describe('visibleLetters', () => {
  it('returns empty for 12 or fewer rows', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => row(`App ${i}`))
    expect(visibleLetters([])).toEqual([])
    expect(visibleLetters(twelve)).toEqual([])
  })
  it('returns letterIndex when more than 12 rows are shown', () => {
    const thirteen = [...Array.from({ length: 12 }, (_, i) => row(`A${i}`)), row('Zed')]
    expect(visibleLetters(thirteen)).toEqual(['A', 'Z'])
  })
})

describe('colorOf', () => {
  it('returns the template colour ignoring case, excluding Custom', () => {
    expect(colorOf('Stripe')).toBe(TEMPLATES.Stripe.color)
    expect(colorOf('stripe')).toBe(TEMPLATES.Stripe.color)
    expect(colorOf('GITHUB')).toBe(TEMPLATES.GitHub.color)
    expect(colorOf('Custom')).not.toBe(TEMPLATES.Custom.color)
    expect(colorOf('Custom')).toMatch(/^hsl\(\d+ 45% 42%\)$/)
  })
  it('falls back to a steady hashed hsl colour for unknown names', () => {
    expect(colorOf('Acme')).toBe(colorOf('Acme'))
    expect(colorOf('Acme')).toMatch(/^hsl\(\d+ 45% 42%\)$/)
  })
})

describe('knownEmails', () => {
  it('removes duplicates case-insensitively and sorts', () => {
    const rows = [
      row('A', 'google', 'b@x.com'),
      row('B', 'google', 'a@x.com'),
      row('C', 'google', 'B@X.com'),
      row('D', 'google', ''),
    ]
    expect(knownEmails(rows)).toEqual(['a@x.com', 'b@x.com'])
  })
})

describe('safeUrl', () => {
  it('allows http(s) and adds https:// when there is no scheme', () => {
    expect(safeUrl('http://a.com')).toBe('http://a.com')
    expect(safeUrl('netflix.com/login')).toBe('https://netflix.com/login')
    expect(safeUrl('localhost:8080')).toBe('https://localhost:8080')
  })
  it('refuses other schemes, protocol-relative, invalid hosts, and empty links', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull()
    expect(safeUrl('data:text/html,hi')).toBeNull()
    expect(safeUrl('//evil.com')).toBeNull()
    expect(safeUrl('http://')).toBeNull()
    expect(safeUrl('not a url')).toBeNull()
    expect(safeUrl('')).toBeNull()
  })
})

describe('exportFileName', () => {
  it('uses the local date', () => {
    expect(exportFileName(new Date(2026, 0, 5))).toBe('authtracker-2026-01-05.csv')
  })
})

describe('toggleMethod', () => {
  it('adds a method that is not selected', () => {
    expect(toggleMethod(['google'], 'github')).toEqual(['google', 'github'])
  })
  it('removes a selected method', () => {
    expect(toggleMethod(['google', 'github'], 'google')).toEqual(['github'])
  })
  it('never removes the last one', () => {
    expect(toggleMethod(['google'], 'google')).toEqual(['google'])
  })
})

describe('TFA_LABELS', () => {
  it('uses plain words', () => {
    expect(TFA_LABELS.app).toBe('Authenticator app')
    expect(TFA_LABELS.none).toBe('No 2FA')
    expect(TFA_LABELS.unknown).toBe('Not set')
  })
})

describe('deleteLoginText', () => {
  it('explains removal without closing the account when no providers are linked', () => {
    expect(deleteLoginText('GitHub', 0)).toBe(
      'This removes GitHub from AuthTracker on all your devices. It does not close the account itself.',
    )
  })

  it('mentions how many linked providers lose their login link', () => {
    expect(deleteLoginText('Google', 1)).toBe(
      'This removes Google from AuthTracker on all your devices. It does not close the account itself. 1 provider will lose its login link.',
    )
    expect(deleteLoginText('Google', 3)).toBe(
      'This removes Google from AuthTracker on all your devices. It does not close the account itself. 3 providers will lose their login link.',
    )
  })
})
