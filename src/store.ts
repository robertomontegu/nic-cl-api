import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Config } from './config.ts'
import type { Order, Outcome, Price } from './registrar.ts'

type State = Outcome | { status: 'unknown' | 'simulated' }
export type Registration = State & {
  id: string
  mode: Config['mode']
  domain: string
  years: number
  autoRenew: false
  quotedPrice: Price
  createdAt: string
}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function openStore(config: Config) {
  const scope = digest([config.mode, config.username])
  if (config.database !== ':memory:') mkdirSync(dirname(config.database), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(config.database)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS registrations (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, key_hash TEXT NOT NULL,
      fingerprint TEXT NOT NULL, domain TEXT NOT NULL, record TEXT NOT NULL,
      status TEXT GENERATED ALWAYS AS (json_extract(record, '$.status')) STORED,
      UNIQUE (scope, key_hash)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_order_per_domain
    ON registrations(scope, domain) WHERE status != 'rejected';
  `)

  function read(id: string): Registration | undefined {
    const row = db.prepare('SELECT record FROM registrations WHERE scope = ? AND id = ?').get(scope, id)
    if (row) return JSON.parse(String(row.record))
  }

  function existing(domain: string, key: string, fingerprint: string) {
    const row = db.prepare('SELECT fingerprint, record FROM registrations WHERE scope = ? AND key_hash = ?')
      .get(scope, digest(key))
    if (row) {
      if (row.fingerprint !== fingerprint) return { error: 'idempotency_conflict' }
      return { replay: JSON.parse(String(row.record)) as Registration }
    }
    const active = findActive(domain)
    if (active) return { error: 'domain_already_submitted', id: active.id }
  }

  function findActive(domain: string) {
    return db.prepare("SELECT id FROM registrations WHERE scope = ? AND domain = ? AND status != 'rejected'")
      .get(scope, domain)
  }

  // No call to the registrar may occur until this insert has committed.
  // An interrupted order is ambiguous even if its HTTP response never arrived.
  function reserve(order: Order, price: Price, key: string, fingerprint: string) {
    const record: Registration = {
      id: randomUUID(), mode: config.mode, domain: order.domain, years: order.years,
      autoRenew: false, quotedPrice: price, createdAt: new Date().toISOString(),
      status: config.mode === 'mock' ? 'simulated' : 'unknown'
    }
    const inserted = db.prepare(`
      INSERT INTO registrations (id, scope, key_hash, fingerprint, domain, record)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(record.id, scope, digest(key), fingerprint, record.domain, JSON.stringify(record))
    return inserted.changes === 1 ? record : undefined
  }

  function finish(record: Registration, result: Outcome) {
    // A slower status check must never overwrite a newer terminal result.
    db.prepare("UPDATE registrations SET record = ? WHERE scope = ? AND id = ? AND status IN ('unknown', 'pending')")
      .run(JSON.stringify({ ...record, ...result }), scope, record.id)
    return read(record.id)!
  }

  return { read, existing, findActive, reserve, finish, close: () => db.close() }
}
