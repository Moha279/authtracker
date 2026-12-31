import { SIGN_IN_METHODS, TFA_TYPES, type AccountRow, type SignInMethod, type TfaType } from './types'
import { normalizeProvider, providerKey } from './providers'

// methods is left out when the source (old CSV, old-style JSON) has only one "method"; merge then keeps the stored list.
export type ParsedRow = Omit<AccountRow, 'id' | 'createdAt' | 'updatedAt' | 'methods'> & { methods?: SignInMethod[] }

export class CsvError extends Error {
  line: number
  constructor(message: string, line: number) {
    super(`CSV line ${line}: ${message}`)
    this.line = line
  }
}

const HEADER = 'name,url,email,methods,tfa,recovery_location,workspace,billing'
const OLD_HEADER = 'name,url,email,method' // older exports still import

const FORMULA_PREFIX = /^[=+\-@\t\r]/

// Prefix spreadsheet formula triggers with ', and wrap in quotes when containing a comma, quote or newline.
function quote(value: string): string {
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function toCsv(rows: AccountRow[]): string {
  const lines = rows.map((r) =>
    [r.name, r.url, r.email, (r.methods ?? [r.method]).join('|'), r.tfa, r.recoveryLocation, r.workspace, r.billing].map(quote).join(','))
  return [HEADER, ...lines].join('\n') + '\n'
}

// Splits CSV text into rows of fields. Each row remembers the file line it started on.
function splitRows(text: string): { fields: string[]; line: number }[] {
  const rows: { fields: string[]; line: number }[] = []
  let fields: string[] = []
  let field = ''
  let inQuotes = false
  let line = 1
  let rowLine = 1

  const endRow = () => {
    fields.push(field)
    // Skip blank lines (a single empty field).
    if (fields.length > 1 || fields[0] !== '') rows.push({ fields, line: rowLine })
    fields = []
    field = ''
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) line++
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(field)
      field = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      endRow()
      line++
      rowLine = line
    } else if (ch === '\n') {
      endRow()
      line++
      rowLine = line
    } else {
      field += ch
    }
  }
  if (inQuotes) throw new CsvError('quote was never closed', rowLine)
  if (field !== '' || fields.length > 0) endRow()
  return rows
}

export function parseCsv(text: string): ParsedRow[] {
  const rows = splitRows(text.replace(/^\uFEFF/, ''))
  const header = rows.length > 0 ? rows[0].fields.join(',') : ''
  if (header !== HEADER && header !== OLD_HEADER) {
    throw new CsvError(`header must be exactly "${HEADER}"`, 1)
  }
  const isOld = header === OLD_HEADER
  const columns = isOld ? 4 : 8

  return rows.slice(1).map(({ fields, line }) => {
    if (fields.length !== columns) throw new CsvError(`expected ${columns} columns`, line)
    const [name, url, rawEmail, rawMethods, rawTfa = '', recoveryLocation = '', workspace = '', billing = ''] = fields
    const email = rawEmail.trim()
    if (!name.trim()) throw new CsvError('name is empty', line)
    if (!email) throw new CsvError('email is empty', line)

    // Several methods are joined by "|"; the old format has just one.
    const methods: SignInMethod[] = []
    for (const part of rawMethods.split('|')) {
      const method = part.trim().toLowerCase()
      if (!SIGN_IN_METHODS.includes(method as SignInMethod)) {
        throw new CsvError(method ? `unknown method "${part.trim()}"` : 'methods is empty', line)
      }
      if (!methods.includes(method as SignInMethod)) methods.push(method as SignInMethod)
    }

    const tfa = rawTfa.trim().toLowerCase() || 'unknown'
    if (!TFA_TYPES.includes(tfa as TfaType)) throw new CsvError(`unknown 2FA type "${rawTfa.trim()}"`, line)
    return {
      name: normalizeProvider(name), url, email, method: methods[0], ...(isOld ? {} : { methods }), tfa: tfa as TfaType,
      recoveryLocation: recoveryLocation.trim(), workspace: workspace.trim(), billing: billing.trim(),
    }
  })
}

// With a methods list in the file it wins. With only one "method", keep the stored list and add it if missing.
function mergeMethods(stored: SignInMethod[], row: ParsedRow): { method: SignInMethod; methods: SignInMethod[] } {
  const methods = row.methods ?? (stored.includes(row.method) ? stored : [...stored, row.method])
  return { method: methods[0], methods }
}

// Same provider + same email (ignoring case) means "update"; anything else is new.
export function mergeAccounts(
  existing: AccountRow[],
  incoming: ParsedRow[],
): { toCreate: ParsedRow[]; toUpdate: AccountRow[] } {
  const keyOf = (r: { name: string; email: string }) => `${providerKey(r.name)}|${r.email.trim().toLowerCase()}`
  const byKey = new Map(existing.map((r) => [keyOf(r), r]))
  // Maps keep one entry per key, so a repeated row in the file replaces the earlier one (last wins).
  const toCreate = new Map<string, ParsedRow>()
  const toUpdate = new Map<string, AccountRow>()

  for (const row of incoming) {
    const key = keyOf(row)
    const match = byKey.get(key)
    if (match) {
      // Blank or default values in the file never wipe saved ones (or an earlier incoming row's).
      const prev = toUpdate.get(match.id) ?? match
      toUpdate.set(match.id, {
        ...prev,
        url: row.url || prev.url,
        ...mergeMethods(prev.methods, row),
        tfa: row.tfa === 'unknown' ? prev.tfa : row.tfa,
        recoveryLocation: row.recoveryLocation || prev.recoveryLocation,
        workspace: row.workspace || prev.workspace,
        billing: row.billing || prev.billing,
      })
    } else {
      toCreate.set(key, row)
    }
  }
  return { toCreate: [...toCreate.values()], toUpdate: [...toUpdate.values()] }
}
