// A tiny stand-in for Cloudflare D1, built on Node's own SQLite (node:sqlite).
// The app code was written for D1; this lets the exact same code run on your own computer
// with no cloud account. Only the parts of D1 that the app uses are implemented.
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

class Statement {
  private params: SQLInputValue[] = []
  constructor(private db: DatabaseSync, readonly sql: string) {}

  bind(...values: unknown[]) {
    this.params = values as SQLInputValue[]
    return this
  }

  async run() {
    const r = this.db.prepare(this.sql).run(...this.params)
    return { success: true, meta: { changes: Number(r.changes) }, results: [] }
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.params) as T | undefined) ?? null
  }

  async all<T = Record<string, unknown>>() {
    const results = this.db.prepare(this.sql).all(...this.params) as T[]
    return { success: true, results, meta: { changes: 0 } }
  }

  // Used by batch(): run inside the caller's transaction.
  runSync() {
    return this.db.prepare(this.sql).run(...this.params)
  }
}

export function openDatabase(file: string) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  if (file !== ':memory:') {
    try { fs.chmodSync(file, 0o600) } catch { /* unsupported on some filesystems */ }
  }
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  return {
    prepare: (sql: string) => new Statement(db, sql),
    // All statements succeed together or none do.
    async batch(statements: Statement[]) {
      db.exec('BEGIN')
      try {
        const out = statements.map((s) => ({ success: true, meta: { changes: Number(s.runSync().changes) } }))
        db.exec('COMMIT')
        return out
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    },
    // Apply every migrations/*.sql file once, in name order.
    migrate(dir: string) {
      db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)')
      const done = new Set((db.prepare('SELECT name FROM _migrations').all() as { name: string }[]).map((r) => r.name))
      for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
        if (done.has(name)) continue
        db.exec('BEGIN')
        try {
          db.exec(fs.readFileSync(path.join(dir, name), 'utf8'))
          db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString())
          db.exec('COMMIT')
        } catch (err) {
          db.exec('ROLLBACK')
          throw err
        }
      }
    },
    // Atomic consistent copy of the whole database into a new file (safe while the app runs).
    backupTo(targetFile: string) {
      fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 })
      const tmp = `${targetFile}.${process.pid}.${Date.now()}.tmp`
      try {
        db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`)
        try { fs.chmodSync(tmp, 0o600) } catch { /* unsupported on some filesystems */ }
        fs.renameSync(tmp, targetFile)
      } catch (err) {
        try { fs.rmSync(tmp, { force: true }) } catch { /* ignore cleanup error */ }
        throw err
      }
    },
    close: () => db.close(),
  }
}

export type LocalDb = ReturnType<typeof openDatabase>
