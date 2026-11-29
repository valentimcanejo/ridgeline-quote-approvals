// The service's own store (quotes, approvals, audit log). Separate from the reporting data, which is
// never written. Production: Postgres with the same schema; audit rows also streamed to WORM storage.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS quotes (
  draft_id               TEXT PRIMARY KEY,
  rfq_id                 TEXT NOT NULL,
  customer_id            TEXT NOT NULL,
  routing_status         TEXT NOT NULL CHECK (routing_status IN ('specialist_only','approver_required','duplicate')),
  state                  TEXT NOT NULL CHECK (state IN ('pending_specialist','pending_approver','approved','rejected','duplicate')),
  specialist_id          TEXT,
  approver_id            TEXT,
  tier_id                TEXT,
  net_total              REAL,
  effective_discount_pct REAL,
  duplicate_of           TEXT REFERENCES quotes(draft_id),
  flags_json             TEXT NOT NULL,
  draft_json             TEXT NOT NULL,
  detail_json            TEXT NOT NULL,
  draft_created_at       TEXT NOT NULL,
  ingested_at            TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  version                INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS quotes_rfq ON quotes (rfq_id, draft_created_at);

-- One decision per quote per stage: a second approval of the same stage violates the constraint.
CREATE TABLE IF NOT EXISTS approvals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id    TEXT NOT NULL REFERENCES quotes(draft_id),
  stage       TEXT NOT NULL CHECK (stage IN ('specialist','approver')),
  decision    TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  actor_id    TEXT NOT NULL,
  comment     TEXT,
  decided_at  TEXT NOT NULL,
  UNIQUE (draft_id, stage)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  actor_id      TEXT NOT NULL,
  action        TEXT NOT NULL,
  draft_id      TEXT,
  state_before  TEXT,
  state_after   TEXT,
  details_json  TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS audit_draft ON audit_log (draft_id, id);

-- Append-only: the database itself refuses edits and deletes of audit rows.
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
`;

export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  return db;
}
