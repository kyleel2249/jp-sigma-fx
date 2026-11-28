-- JP SIGMA FX D1 baseline schema.
-- Financial values are stored as integer ten-billionths (1 unit = 10^10)
-- to avoid SQLite floating-point rounding in the authoritative ledger.
-- API adapters must convert decimal strings/numbers to/from this scale.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS app_users (
  uid TEXT PRIMARY KEY,
  email TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  disabled_at TEXT
);

CREATE TABLE IF NOT EXISTS account_state (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  mode TEXT NOT NULL DEFAULT 'DEMO' CHECK (mode IN ('DEMO','LIVE')),
  demo_balance_i INTEGER NOT NULL DEFAULT 100000000000000 CHECK (demo_balance_i >= 0),
  demo_equity_i INTEGER NOT NULL DEFAULT 100000000000000,
  daily_realized_pnl_i INTEGER NOT NULL DEFAULT 0,
  daily_pnl_date TEXT NOT NULL DEFAULT (date('now')),
  peak_equity_i INTEGER NOT NULL DEFAULT 100000000000000,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS global_controls (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  emergency_stop INTEGER NOT NULL DEFAULT 0 CHECK (emergency_stop IN (0,1)),
  reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS strategy_controls (
  uid TEXT NOT NULL REFERENCES app_users(uid),
  strategy_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(uid,strategy_id)
);

CREATE TABLE IF NOT EXISTS risk_limits (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  max_daily_loss_bps INTEGER NOT NULL DEFAULT 300 CHECK (max_daily_loss_bps BETWEEN 1 AND 2000),
  max_drawdown_bps INTEGER NOT NULL DEFAULT 800 CHECK (max_drawdown_bps BETWEEN 1 AND 3000),
  max_open_positions INTEGER NOT NULL DEFAULT 3 CHECK (max_open_positions BETWEEN 1 AND 20),
  max_risk_per_trade_bps INTEGER NOT NULL DEFAULT 50 CHECK (max_risk_per_trade_bps BETWEEN 1 AND 200),
  max_notional_exposure_bps INTEGER NOT NULL DEFAULT 20000 CHECK (max_notional_exposure_bps BETWEEN 1 AND 100000)
);

CREATE TABLE IF NOT EXISTS market_ticks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  symbol TEXT NOT NULL,
  price_i INTEGER NOT NULL CHECK (price_i > 0),
  bid_i INTEGER,
  ask_i INTEGER,
  event_time TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS market_ticks_symbol_time_idx ON market_ticks(symbol,event_time DESC);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  client_order_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('DEMO','LIVE')),
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  quantity_i INTEGER NOT NULL CHECK (quantity_i > 0),
  order_type TEXT NOT NULL DEFAULT 'MARKET',
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED','FILLED','REJECTED','CANCELLED')),
  requested_price_i INTEGER,
  fill_price_i INTEGER,
  fee_i INTEGER NOT NULL DEFAULT 0,
  slippage_i INTEGER NOT NULL DEFAULT 0,
  realized_pnl_i INTEGER NOT NULL DEFAULT 0,
  rejection_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  filled_at TEXT,
  UNIQUE(uid,client_order_id,mode)
);
CREATE INDEX IF NOT EXISTS orders_uid_created_idx ON orders(uid,created_at DESC);

CREATE TABLE IF NOT EXISTS positions (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  mode TEXT NOT NULL CHECK (mode IN ('DEMO','LIVE')),
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  quantity_i INTEGER NOT NULL CHECK (quantity_i > 0),
  entry_price_i INTEGER NOT NULL CHECK (entry_price_i > 0),
  stop_price_i INTEGER NOT NULL CHECK (stop_price_i > 0),
  take_profit_i INTEGER,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS positions_open_uid_idx ON positions(uid,mode,status);
CREATE UNIQUE INDEX IF NOT EXISTS positions_one_open_per_symbol_idx
  ON positions(uid,mode,symbol) WHERE status='OPEN';

CREATE TABLE IF NOT EXISTS ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  mode TEXT NOT NULL CHECK (mode IN ('DEMO','LIVE')),
  order_id TEXT REFERENCES orders(id),
  entry_type TEXT NOT NULL,
  amount_i INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ledger_uid_created_idx ON ledger_entries(uid,created_at DESC);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  actor_uid TEXT NOT NULL,
  event_type TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS audit_uid_created_idx ON audit_events(uid,created_at DESC);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0001_d1_baseline');
