-- MetaTrader 5 order ledger: one row per submitted order, idempotent on (uid, client_order_id).
-- UNKNOWN means the broker result is uncertain (timeout / 5xx) and must be reconciled before any retry.
CREATE TABLE IF NOT EXISTS mt5_orders (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  client_order_id TEXT NOT NULL,
  mt5_client_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  volume REAL NOT NULL CHECK (volume > 0),
  stop_loss REAL NOT NULL,
  take_profit REAL,
  state TEXT NOT NULL CHECK (state IN ('SUBMITTING','FILLED','REJECTED','UNKNOWN','CLOSED')),
  mt5_order_id TEXT,
  mt5_position_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (uid, client_order_id)
);
CREATE INDEX IF NOT EXISTS idx_mt5_orders_uid_state ON mt5_orders(uid, state);
CREATE INDEX IF NOT EXISTS idx_mt5_orders_position ON mt5_orders(uid, mt5_position_id);
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0008_mt5_orders');
