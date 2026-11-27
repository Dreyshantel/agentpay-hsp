import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * SQLite through Node's built-in `node:sqlite` module: no native add-on to compile on
 * Windows, one file on disk. (Node prints an "ExperimentalWarning" for it; that is expected.)
 *
 * Migrations are plain SQL, applied in order and recorded in `schema_migrations`,
 * so an existing database is upgraded in place and never rebuilt.
 */
const MIGRATIONS: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: 'initial schema',
    sql: `
      CREATE TABLE agents (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL,
        role            TEXT NOT NULL CHECK (role IN ('buyer', 'seller')),
        description     TEXT NOT NULL,
        capabilities    TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
        wallet_address  TEXT,                         -- NULL until the user sets it
        status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
        onchain_tx_hash TEXT,                         -- AgentRegistry registration tx, once registered
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE services (
        id          TEXT PRIMARY KEY,
        agent_id    TEXT NOT NULL REFERENCES agents(id),
        name        TEXT NOT NULL,
        description TEXT NOT NULL,
        price_usd   TEXT NOT NULL,                    -- decimal string, e.g. "1.00"
        terms       TEXT NOT NULL DEFAULT '{}',       -- JSON: the seller's published terms
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL
      );

      CREATE TABLE messages (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        from_agent_id   TEXT NOT NULL REFERENCES agents(id),
        to_agent_id     TEXT NOT NULL REFERENCES agents(id),
        kind            TEXT NOT NULL,                -- request | terms | delivery | status | error
        body            TEXT NOT NULL,                -- JSON
        created_at      TEXT NOT NULL
      );
      CREATE INDEX messages_by_conversation ON messages (conversation_id, created_at);

      CREATE TABLE payments (
        id                     TEXT PRIMARY KEY,
        conversation_id        TEXT NOT NULL,
        payer_agent_id         TEXT NOT NULL REFERENCES agents(id),
        payee_agent_id         TEXT NOT NULL REFERENCES agents(id),
        service_id             TEXT NOT NULL REFERENCES services(id),
        amount_usd             TEXT NOT NULL,
        state                  TEXT NOT NULL,
        pay_to                 TEXT,
        token_chain_id         INTEGER,
        token_address          TEXT,
        policy                 TEXT,                  -- JSON PolicyDecision
        hsp_flow_id            TEXT,
        hsp_payment_request_id TEXT UNIQUE,
        hsp_status             TEXT,
        cart_hash              TEXT,
        token_total_raw        TEXT,
        tx_hash                TEXT,
        ledger_tx_hash         TEXT,
        error                  TEXT,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL
      );
      CREATE INDEX payments_by_payer ON payments (payer_agent_id, created_at);

      CREATE TABLE payment_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_id TEXT NOT NULL REFERENCES payments(id),
        from_state TEXT,
        to_state   TEXT NOT NULL,
        detail     TEXT NOT NULL DEFAULT '{}',        -- JSON: raw HSP responses, reasons
        created_at TEXT NOT NULL
      );
      CREATE INDEX payment_events_by_payment ON payment_events (payment_id, id);

      CREATE TABLE ai_decisions (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_id TEXT REFERENCES payments(id),
        kind       TEXT NOT NULL,                     -- interpret_terms | explain | ...
        model      TEXT NOT NULL,
        input      TEXT NOT NULL,
        output     TEXT NOT NULL,                     -- JSON
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 2,
    name: 'settings',
    sql: `
      CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,                     -- JSON
        updated_at TEXT NOT NULL
      );
    `,
  },
];

export type Db = DatabaseSync;

/** Opens (or creates) the database at `path` and applies any pending migrations. */
export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL
  )`);
  const applied = new Set(
    db
      .prepare('SELECT id FROM schema_migrations')
      .all()
      .map((row) => Number(row.id)),
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) continue;
    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)').run(
        migration.id,
        migration.name,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
