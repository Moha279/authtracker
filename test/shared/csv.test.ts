import { describe, it, expect } from 'vitest'
import { toCsv, parseCsv, mergeAccounts, CsvError, type ParsedRow } from '../../src/shared/csv'
import type { AccountRow } from '../../src/shared/types'

const NEW_HEADER = 'name,url,email,methods,tfa,recovery_location,workspace,billing'

// A parsed row with the v2 fields at their defaults; pass overrides for the rest.
const parsed = (r: Partial<ParsedRow> & Pick<ParsedRow, 'name' | 'url' | 'email' | 'method'>): ParsedRow => ({
  methods: [r.method], tfa: 'unknown', recoveryLocation: '', workspace: '', billing: '', ...r,
})
const rows: ParsedRow[] = [
  parsed({ name: 'Acme, Inc.', url: 'https://acme.com/\nlogin', email: 'a"b@x.com', method: 'google', tfa: 'app', recoveryLocation: 'Safe, box', workspace: 'Acme "Co"', billing: 'Visa' }),
  parsed({ name: 'Plain', url: '', email: 'p@x.com', method: 'github', methods: ['github', 'passkey'] }),
]
// What an old-format CSV row parses to: no methods list.
const oldRow = (r: Omit<ParsedRow, 'methods' | 'tfa' | 'recoveryLocation' | 'workspace' | 'billing'>): ParsedRow => ({
  ...r, tfa: 'unknown', recoveryLocation: '', workspace: '', billing: '',
})
const full = (r: ParsedRow, id = '1'): AccountRow => ({ ...r, methods: r.methods ?? [r.method], id, createdAt: 't', updatedAt: 't' })

describe('csv', () => {
  it('writes the exact header', () => {
    expect(toCsv([]).split('\n')[0]).toBe(NEW_HEADER)
  })
  it('round-trips tricky fields', () => {
    expect(parseCsv(toCsv(rows.map((r) => full(r))))).toEqual(rows)
  })
  it('imports the old 4-column header with defaults', () => {
    expect(parseCsv('name,url,email,method\nX,,x@x.com,google\n')).toEqual([
      { name: 'X', url: '', email: 'x@x.com', method: 'google', tfa: 'unknown', recoveryLocation: '', workspace: '', billing: '' },
    ])
  })
  it('joins several methods with |', () => {
    const text = toCsv([full(rows[1])])
    expect(text.split('\n')[1]).toBe('Plain,,p@x.com,github|passkey,unknown,,,')
    expect(parseCsv(text)[0].methods).toEqual(['github', 'passkey'])
  })
  it('prefixes spreadsheet formula triggers with a leading single quote', () => {
    const tricky = [
      full(parsed({ name: '=CMD|"/C calc"!A0', url: '+1+1', email: '-a@x.com', method: 'email', recoveryLocation: '@SUM(A1)', workspace: '\tws', billing: '\rbill' })),
    ]
    const line = toCsv(tricky).split('\n')[1]
    expect(line).toBe('"\'=CMD|""/C calc""!A0",\'+1+1,\'-a@x.com,email,unknown,\'@SUM(A1),\'\tws,"\'\rbill"')
  })
  it('rejects an unknown method with the line number', () => {
    const text = 'name,url,email,method\nX,,x@x.com,fax\n'
    expect(() => parseCsv(text)).toThrow(CsvError)
    expect(() => parseCsv(text)).toThrow(/line 2/)
  })
  it('rejects an unknown 2FA type with the line number', () => {
    const text = `${NEW_HEADER}\nX,,x@x.com,google,fax,,,\n`
    expect(() => parseCsv(text)).toThrow(CsvError)
    expect(() => parseCsv(text)).toThrow(/^CSV line 2: /)
  })
  it('rejects an empty methods cell and an unknown method in the list', () => {
    expect(() => parseCsv(`${NEW_HEADER}\nX,,x@x.com,,none,,,\n`)).toThrow(/line 2/)
    expect(() => parseCsv(`${NEW_HEADER}\nX,,x@x.com,google|fax,none,,,\n`)).toThrow(/line 2/)
  })
  it('rejects an empty email with the line number', () => {
    expect(() => parseCsv('name,url,email,method\nX,,  ,email\n')).toThrow('CSV line 2: email is empty')
  })
  it('normalizes the provider name', () => {
    expect(parseCsv('name,url,email,method\n" Netflix  ",,a@x.com,email\n')[0].name).toBe('Netflix')
  })
  it('rejects a wrong header', () => {
    expect(() => parseCsv('a,b,c,d\n')).toThrow(/line 1/)
  })
  it('counts lines correctly after a multi-line quoted field', () => {
    const text = 'name,url,email,method\n"A","l1\nl2",a@x.com,email\nB,,b@x.com,nope\n'
    try {
      parseCsv(text)
      throw new Error('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(CsvError)
      expect((e as CsvError).line).toBe(4)
    }
  })
  it('rejects a row with the wrong number of columns', () => {
    expect(() => parseCsv('name,url,email,method\nA,b\n')).toThrow(/line 2/)
    expect(() => parseCsv(`${NEW_HEADER}\nA,b,c,google\n`)).toThrow(/line 2/)
  })
  it('handles UTF-8 BOM, CRLF/CR line endings, and trims email/method case', () => {
    const bomCrlf = '\uFEFFname,url,email,method\r\nGitHub,https://github.com,  Me@Example.com , GITHUB \r\n'
    expect(parseCsv(bomCrlf)).toEqual([oldRow({ name: 'GitHub', url: 'https://github.com', email: 'Me@Example.com', method: 'github' })])
    const crOnly = 'name,url,email,method\rApple,,u@x.com,Apple\r'
    expect(parseCsv(crOnly)).toEqual([oldRow({ name: 'Apple', url: '', email: 'u@x.com', method: 'apple' })])
  })
})

describe('mergeAccounts', () => {
  it('matches on provider key and lower-cased email', () => {
    const existing = [full(parsed({ name: 'netflix', url: '', email: 'me@gmail.com', method: 'google' }))]
    const incoming: ParsedRow[] = [parsed({ name: 'Netflix', url: 'https://netflix.com', email: 'ME@gmail.com', method: 'email' })]
    const { toCreate, toUpdate } = mergeAccounts(existing, incoming)
    expect(toCreate).toHaveLength(0)
    expect(toUpdate).toHaveLength(1)
    expect(toUpdate[0].id).toBe('1')
    expect(toUpdate[0].methods).toEqual(['email'])
    expect(toUpdate[0].method).toBe('email')
  })
  it('makes one create for duplicate incoming rows (last wins)', () => {
    const a = parsed({ name: 'Foo', url: 'a', email: 'x@x.com', method: 'email' })
    const b = parsed({ name: 'foo', url: 'b', email: 'X@x.com', method: 'github' })
    const { toCreate } = mergeAccounts([], [a, b])
    expect(toCreate).toEqual([b])
  })
  it('makes one update for duplicates matching the same existing row (last wins)', () => {
    const existing = [full(parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'email' }), '7')]
    const a = oldRow({ name: 'Foo', url: 'a', email: 'x@x.com', method: 'email' })
    const b = oldRow({ name: 'Foo', url: 'b', email: 'x@x.com', method: 'github' })
    const { toCreate, toUpdate } = mergeAccounts(existing, [a, b])
    expect(toCreate).toHaveLength(0)
    expect(toUpdate).toHaveLength(1)
    expect(toUpdate[0]).toMatchObject({ id: '7', url: 'b', methods: ['email', 'github'] })
  })
  it('keeps the existing url when the imported url is blank', () => {
    const existing = [full(parsed({ name: 'Foo', url: 'https://foo.com', email: 'x@x.com', method: 'email' }))]
    const { toUpdate } = mergeAccounts(existing, [oldRow({ name: 'Foo', url: '', email: 'x@x.com', method: 'github' })])
    expect(toUpdate[0].url).toBe('https://foo.com')
    expect(toUpdate[0].methods).toEqual(['email', 'github'])
  })
  it('keeps an earlier incoming url when a later duplicate row has a blank url', () => {
    const existing = [full(parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'email' }), '9')]
    const a = oldRow({ name: 'Foo', url: 'https://foo.com', email: 'x@x.com', method: 'email' })
    const b = oldRow({ name: 'Foo', url: '', email: 'x@x.com', method: 'passkey' })
    const { toUpdate } = mergeAccounts(existing, [a, b])
    expect(toUpdate).toHaveLength(1)
    expect(toUpdate[0]).toMatchObject({ id: '9', url: 'https://foo.com', methods: ['email', 'passkey'] })
  })
  it('keeps stored 2FA, recovery, workspace and billing when the import only has defaults', () => {
    const existing = [full(parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'email', tfa: 'app', recoveryLocation: 'Safe', workspace: 'Team', billing: 'Visa' }))]
    const { toUpdate } = mergeAccounts(existing, [parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'github' })])
    expect(toUpdate[0]).toMatchObject({ method: 'github', tfa: 'app', recoveryLocation: 'Safe', workspace: 'Team', billing: 'Visa' })
  })
  it('takes the imported 2FA and details when they are filled in', () => {
    const existing = [full(parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'email', tfa: 'sms', workspace: 'Old' }))]
    const { toUpdate } = mergeAccounts(existing, [parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'email', tfa: 'key', workspace: 'New' })])
    expect(toUpdate[0]).toMatchObject({ tfa: 'key', workspace: 'New' })
  })
  it('keeps a stored methods list when the row has only one method, adding it if missing', () => {
    const existing = [full(parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'github', methods: ['github', 'passkey'] }))]
    const same = mergeAccounts(existing, [oldRow({ name: 'Foo', url: '', email: 'x@x.com', method: 'passkey' })])
    expect(same.toUpdate[0]).toMatchObject({ method: 'github', methods: ['github', 'passkey'] })
    const added = mergeAccounts(existing, [oldRow({ name: 'Foo', url: '', email: 'x@x.com', method: 'apple' })])
    expect(added.toUpdate[0]).toMatchObject({ method: 'github', methods: ['github', 'passkey', 'apple'] })
  })
  it('replaces the stored methods when the row has an explicit list', () => {
    const existing = [full(parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'github', methods: ['github', 'passkey'] }))]
    const { toUpdate } = mergeAccounts(existing, [parsed({ name: 'Foo', url: '', email: 'x@x.com', method: 'apple', methods: ['apple'] })])
    expect(toUpdate[0]).toMatchObject({ method: 'apple', methods: ['apple'] })
  })
  it('creates when nothing matches', () => {
    const { toCreate, toUpdate } = mergeAccounts([], rows)
    expect(toCreate).toHaveLength(2)
    expect(toUpdate).toHaveLength(0)
  })
})
