-- Separate live exchange connectivity from demo execution and require an auditable
-- connection record before a future live-order release can be authorized.
CREATE TABLE IF NOT EXISTS live_exchange_connections (
  uid TEXT NOT NULL REFERENCES app_users(uid),
  venue TEXT NOT NULL CHECK (venue IN ('BINANCE','BITGET')),
  environment TEXT NOT NULL CHECK (environment IN ('TESTNET','PRODUCTION')),
  connected INTEGER NOT NULL DEFAULT 0 CHECK (connected IN (0,1)),
  account_label TEXT,
  last_verified_at TEXT,
  last_error_code TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(uid,venue)
);

CREATE TABLE IF NOT EXISTS live_trading_authorizations (
  uid TEXT NOT NULL REFERENCES app_users(uid),
  venue TEXT NOT NULL CHECK (venue IN ('BINANCE','BITGET')),
  environment TEXT NOT NULL CHECK (environment IN ('TESTNET','PRODUCTION')),
  authorized INTEGER NOT NULL DEFAULT 0 CHECK (authorized IN (0,1)),
  authorized_at TEXT,
  expires_at TEXT,
  revoked_at TEXT,
  PRIMARY KEY(uid,venue)
);

CREATE TABLE IF NOT EXISTS trading_preferences (
  uid TEXT PRIMARY KEY REFERENCES app_users(uid),
  active_mode TEXT NOT NULL DEFAULT 'DEMO' CHECK (active_mode IN ('DEMO','LIVE')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0003_live_mode_foundation');
