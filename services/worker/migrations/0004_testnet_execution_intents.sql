-- Durable testnet execution intents. A network timeout is recorded as UNKNOWN and
-- must be reconciled before retrying; never blindly resubmit an uncertain order.
CREATE TABLE IF NOT EXISTS testnet_execution_intents (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES app_users(uid),
  venue TEXT NOT NULL CHECK (venue IN ('BINANCE','BITGET')),
  environment TEXT NOT NULL CHECK (environment = 'TESTNET'),
  client_order_id TEXT NOT NULL,
  exchange_client_order_id TEXT NOT NULL,
  symbol TEXT NOT NULL CHECK (symbol IN ('XAUTUSDT','BTCUSDT','SOPHUSDT')),
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  quantity TEXT NOT NULL,
  stop_price TEXT NOT NULL,
  take_profit TEXT,
  state TEXT NOT NULL CHECK (state IN ('CREATED','SUBMITTING','SUBMITTED','PROTECTED','FAILED','UNKNOWN')),
  exchange_order_id TEXT,
  protection_json TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(uid,venue,client_order_id)
);
CREATE INDEX IF NOT EXISTS testnet_intents_uid_created_idx
  ON testnet_execution_intents(uid,created_at DESC);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0004_testnet_execution_intents');
