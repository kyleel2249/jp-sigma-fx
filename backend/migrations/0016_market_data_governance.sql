-- Durable provider-separated candle history and point-in-time economic release vintages.
CREATE TABLE IF NOT EXISTS fx_candle_observations (
  pair TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  provider TEXT NOT NULL,
  candle_at INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (pair, timeframe, provider, candle_at)
);
CREATE INDEX IF NOT EXISTS idx_fx_candle_history_time ON fx_candle_observations(pair, timeframe, candle_at);
CREATE INDEX IF NOT EXISTS idx_fx_candle_history_provider ON fx_candle_observations(provider, fetched_at DESC);
CREATE TABLE IF NOT EXISTS economic_release_vintages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL,
  source TEXT NOT NULL,
  event_title TEXT NOT NULL,
  currency TEXT,
  importance INTEGER NOT NULL DEFAULT 0,
  release_at INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  actual TEXT,
  forecast TEXT,
  previous TEXT,
  raw_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(event_key, observed_at, actual)
);
CREATE INDEX IF NOT EXISTS idx_economic_release_asof ON economic_release_vintages(event_key, observed_at);
CREATE INDEX IF NOT EXISTS idx_economic_release_time ON economic_release_vintages(release_at, currency);
CREATE TABLE IF NOT EXISTS market_data_provider_stats (
  provider TEXT PRIMARY KEY,
  observations INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  last_success_at INTEGER,
  last_failure_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS market_data_schedule (
  task TEXT PRIMARY KEY,
  last_started_at INTEGER,
  last_success_at INTEGER,
  next_due_at INTEGER,
  last_status TEXT,
  updated_at INTEGER NOT NULL
);

-- Pair/timeframe-scoped reliability so a provider's success on one pair cannot mask failures on another.
CREATE TABLE IF NOT EXISTS fx_pair_provider_stats (
  pair TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  provider TEXT NOT NULL,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  last_success_at INTEGER,
  last_failure_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (pair, timeframe, provider)
);

-- Provider-specific historical cursor: initial history is downloaded once, then older pages and new candles advance independently.
CREATE TABLE IF NOT EXISTS fx_history_backfill_state (
  pair TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  provider TEXT NOT NULL,
  oldest_at INTEGER,
  complete INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (pair, timeframe, provider)
);
