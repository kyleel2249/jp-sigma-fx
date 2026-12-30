-- Isolated virtual trading book. No row in these tables is an exchange order or exchange fill.
CREATE TABLE IF NOT EXISTS demo_wallets (
  uid TEXT PRIMARY KEY,
  balance_usdt REAL NOT NULL,
  initial_balance_usdt REAL NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS demo_orders (
  uid TEXT NOT NULL,
  client_order_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('LONG','SHORT')),
  strategy_id TEXT,
  agent_id TEXT,
  bot_id TEXT,
  notional_usd REAL NOT NULL,
  leverage INTEGER NOT NULL,
  quantity REAL NOT NULL,
  requested_price REAL NOT NULL,
  fill_price REAL NOT NULL,
  fee_usdt REAL NOT NULL,
  status TEXT NOT NULL,
  market_snapshot_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (uid, client_order_id)
);
CREATE INDEX IF NOT EXISTS idx_demo_orders_recent ON demo_orders(uid, created_at DESC);
CREATE TABLE IF NOT EXISTS demo_positions (
  uid TEXT NOT NULL,
  position_id TEXT NOT NULL,
  client_order_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('LONG','SHORT')),
  strategy_id TEXT,
  agent_id TEXT,
  bot_id TEXT,
  quantity REAL NOT NULL,
  entry_price REAL NOT NULL,
  notional_usd REAL NOT NULL,
  margin_usdt REAL NOT NULL,
  fee_open_usdt REAL NOT NULL,
  take_profit_price REAL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  exit_price REAL,
  realised_pnl_usdt REAL,
  fee_close_usdt REAL,
  PRIMARY KEY (uid, position_id),
  UNIQUE (uid, client_order_id)
);
CREATE INDEX IF NOT EXISTS idx_demo_positions_open ON demo_positions(uid, status, opened_at DESC);
CREATE TABLE IF NOT EXISTS demo_fills (
  uid TEXT NOT NULL,
  fill_id TEXT NOT NULL,
  client_order_id TEXT NOT NULL,
  position_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  fee_usdt REAL NOT NULL,
  liquidity_type TEXT NOT NULL,
  simulated INTEGER NOT NULL DEFAULT 1 CHECK (simulated = 1),
  simulated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, fill_id)
);
CREATE INDEX IF NOT EXISTS idx_demo_fills_recent ON demo_fills(uid, simulated_at DESC);