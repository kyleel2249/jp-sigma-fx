-- MetaTrader 5 connectivity: order intents (idempotency + audit), account equity peaks and auto-trade settings.
CREATE TABLE IF NOT EXISTS mt5_orders (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  client_order_id TEXT NOT NULL,
  account_key TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  volume REAL NOT NULL CHECK (volume > 0),
  stop_price REAL NOT NULL CHECK (stop_price > 0),
  take_profit REAL,
  state TEXT NOT NULL CHECK (state IN ('SUBMITTING','FILLED','REJECTED','UNKNOWN')),
  source TEXT NOT NULL CHECK (source IN ('MANUAL','AGENT')),
  result_json TEXT NOT NULL DEFAULT '{}',
  risk_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(uid,client_order_id)
);
CREATE INDEX IF NOT EXISTS mt5_orders_uid_created_idx ON mt5_orders(uid,created_at DESC);
-- At most one in-flight or uncertain order per user: serialises risk checks and blocks blind retries.
CREATE UNIQUE INDEX IF NOT EXISTS mt5_orders_one_unresolved_idx
  ON mt5_orders(uid) WHERE state IN ('SUBMITTING','UNKNOWN');

CREATE TABLE IF NOT EXISTS mt5_equity_peaks (
  uid TEXT NOT NULL REFERENCES app_users(uid),
  account_key TEXT NOT NULL,
  peak_equity REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(uid,account_key)
);

CREATE TABLE IF NOT EXISTS mt5_autotrade (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  symbols TEXT NOT NULL DEFAULT '',
  interval TEXT NOT NULL DEFAULT '5m' CHECK (interval IN ('1m','5m','15m','1h','4h')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0008_mt5');
