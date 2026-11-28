-- Dynamic catalog of all active USDT-margined perpetual contracts.
CREATE TABLE IF NOT EXISTS market_instruments (
  venue TEXT NOT NULL CHECK (venue IN ('BINANCE','BITGET')),
  symbol TEXT NOT NULL,
  base_asset TEXT NOT NULL,
  quote_asset TEXT NOT NULL CHECK (quote_asset='USDT'),
  contract_type TEXT NOT NULL CHECK (contract_type='PERPETUAL'),
  status TEXT NOT NULL,
  quantity_step TEXT,
  minimum_quantity TEXT,
  maximum_quantity TEXT,
  price_tick TEXT,
  minimum_notional TEXT,
  maximum_leverage TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  synced_at TEXT NOT NULL,
  PRIMARY KEY(venue,symbol)
);
CREATE INDEX IF NOT EXISTS market_instruments_search_idx
  ON market_instruments(venue,status,symbol);

CREATE TABLE IF NOT EXISTS market_catalog_sync (
  venue TEXT PRIMARY KEY CHECK (venue IN ('BINANCE','BITGET')),
  synced_at TEXT NOT NULL,
  instrument_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS market_watchlist (
  uid TEXT NOT NULL REFERENCES app_users(uid),
  venue TEXT NOT NULL CHECK (venue IN ('BINANCE','BITGET')),
  symbol TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(uid,venue,symbol),
  FOREIGN KEY(venue,symbol) REFERENCES market_instruments(venue,symbol)
);
CREATE INDEX IF NOT EXISTS market_watchlist_active_idx
  ON market_watchlist(enabled,venue,symbol);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0005_market_instrument_catalog');
