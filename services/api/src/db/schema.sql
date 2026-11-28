CREATE TABLE IF NOT EXISTS app_users (
  uid TEXT PRIMARY KEY,
  email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  disabled_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS account_state (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  mode TEXT NOT NULL DEFAULT 'DEMO' CHECK (mode IN ('DEMO','LIVE')),
  demo_balance NUMERIC(24,8) NOT NULL DEFAULT 10000 CHECK (demo_balance >= 0),
  demo_equity NUMERIC(24,8) NOT NULL DEFAULT 10000,
  daily_realized_pnl NUMERIC(24,8) NOT NULL DEFAULT 0,
  daily_pnl_date DATE NOT NULL DEFAULT CURRENT_DATE,
  peak_equity NUMERIC(24,8) NOT NULL DEFAULT 10000,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE account_state ADD COLUMN IF NOT EXISTS daily_pnl_date DATE NOT NULL DEFAULT CURRENT_DATE;
CREATE TABLE IF NOT EXISTS global_controls (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  emergency_stop BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT,
  version BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS strategy_controls (
  uid TEXT NOT NULL REFERENCES app_users(uid),
  strategy_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(uid,strategy_id)
);
CREATE TABLE IF NOT EXISTS risk_limits (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  max_daily_loss_pct NUMERIC(8,4) NOT NULL DEFAULT 3 CHECK (max_daily_loss_pct > 0 AND max_daily_loss_pct <= 20),
  max_drawdown_pct NUMERIC(8,4) NOT NULL DEFAULT 8 CHECK (max_drawdown_pct > 0 AND max_drawdown_pct <= 30),
  max_open_positions INTEGER NOT NULL DEFAULT 3 CHECK (max_open_positions BETWEEN 1 AND 20),
  max_risk_per_trade_pct NUMERIC(8,4) NOT NULL DEFAULT 0.5 CHECK (max_risk_per_trade_pct > 0 AND max_risk_per_trade_pct <= 2),
  max_notional_exposure_pct NUMERIC(8,4) NOT NULL DEFAULT 200 CHECK (max_notional_exposure_pct > 0 AND max_notional_exposure_pct <= 1000)
);
ALTER TABLE risk_limits ADD COLUMN IF NOT EXISTS max_notional_exposure_pct NUMERIC(8,4) NOT NULL DEFAULT 200 CHECK (max_notional_exposure_pct > 0 AND max_notional_exposure_pct <= 1000);
CREATE TABLE IF NOT EXISTS market_ticks (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  symbol TEXT NOT NULL,
  price NUMERIC(24,10) NOT NULL CHECK (price > 0),
  bid NUMERIC(24,10),
  ask NUMERIC(24,10),
  event_time TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS market_ticks_symbol_time_idx ON market_ticks(symbol,event_time DESC);
CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  client_order_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('DEMO','LIVE')),
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  quantity NUMERIC(24,10) NOT NULL CHECK (quantity > 0),
  order_type TEXT NOT NULL DEFAULT 'MARKET',
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED','FILLED','REJECTED','CANCELLED')),
  requested_price NUMERIC(24,10),
  fill_price NUMERIC(24,10),
  fee NUMERIC(24,10) NOT NULL DEFAULT 0,
  slippage NUMERIC(24,10) NOT NULL DEFAULT 0,
  realized_pnl NUMERIC(24,10) NOT NULL DEFAULT 0,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  filled_at TIMESTAMPTZ,
  UNIQUE(uid,client_order_id,mode)
);
CREATE TABLE IF NOT EXISTS positions (
  id UUID PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  mode TEXT NOT NULL CHECK (mode IN ('DEMO','LIVE')),
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  quantity NUMERIC(24,10) NOT NULL CHECK (quantity > 0),
  entry_price NUMERIC(24,10) NOT NULL,
  stop_price NUMERIC(24,10) NOT NULL,
  take_profit NUMERIC(24,10),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS positions_open_uid_idx ON positions(uid,mode,status);
CREATE UNIQUE INDEX IF NOT EXISTS positions_one_open_per_symbol_idx ON positions(uid,mode,symbol) WHERE status='OPEN';
CREATE TABLE IF NOT EXISTS ledger_entries (
  id BIGSERIAL PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  mode TEXT NOT NULL CHECK (mode IN ('DEMO','LIVE')),
  order_id UUID REFERENCES orders(id),
  entry_type TEXT NOT NULL,
  amount NUMERIC(24,10) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_events (
  id BIGSERIAL PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  actor_uid TEXT NOT NULL,
  event_type TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
