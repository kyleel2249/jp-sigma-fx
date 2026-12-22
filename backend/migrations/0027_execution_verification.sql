-- End-to-end execution verification: one row per order intent; stages_json holds each stage's status, timestamp and reason.
CREATE TABLE IF NOT EXISTS execution_runs (
  uid                 TEXT    NOT NULL,
  client_order_id     TEXT    NOT NULL,
  symbol              TEXT    NOT NULL,
  side                TEXT    NOT NULL,
  origin              TEXT    NOT NULL,
  exchange_client_oid TEXT,
  exchange_order_id   TEXT,
  filled_size         REAL,
  avg_price           REAL,
  filled_at           INTEGER,
  stages_json         TEXT    NOT NULL,
  outcome             TEXT    NOT NULL,
  is_open             INTEGER NOT NULL DEFAULT 1,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  checked_at          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, client_order_id)
);
CREATE INDEX IF NOT EXISTS idx_execution_runs_recent ON execution_runs (uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_runs_open ON execution_runs (uid, is_open, checked_at);
