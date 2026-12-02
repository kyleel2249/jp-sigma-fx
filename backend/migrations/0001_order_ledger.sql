-- Order ledger for the jp-sigma-fx-ledger D1 database (binding: LEDGER_DB).
-- Audit trail only: it records what was requested and what the server/exchange answered.
-- It never gates or changes order execution.
CREATE TABLE IF NOT EXISTS order_ledger (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  client_order_id   TEXT    NOT NULL UNIQUE,
  uid               TEXT    NOT NULL,
  exchange          TEXT    NOT NULL,
  symbol            TEXT    NOT NULL,
  side              TEXT    NOT NULL,
  capital_usd       REAL    NOT NULL,
  leverage          INTEGER NOT NULL,
  tp_percent        REAL    NOT NULL,
  sl_percent        REAL    NOT NULL,
  requested_mode    TEXT,
  mode              TEXT,
  status            TEXT    NOT NULL DEFAULT 'pending',
  http_status       INTEGER,
  exchange_order_id TEXT,
  error             TEXT,
  attempts          INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_ledger_uid_created ON order_ledger (uid, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_order_ledger_status ON order_ledger (status);
