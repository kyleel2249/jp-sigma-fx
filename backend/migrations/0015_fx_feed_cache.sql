-- Newest validated FX candles per pair and timeframe, shared by all Worker instances (cache only, safe to empty).
CREATE TABLE IF NOT EXISTS fx_candle_cache (
  pair TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  provider TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  size INTEGER NOT NULL,
  candles_json TEXT NOT NULL,
  PRIMARY KEY (pair, timeframe)
);
-- Providers that must not be called until a given time (rate limit, daily quota, rejected key).
CREATE TABLE IF NOT EXISTS fx_provider_holds (
  provider TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  until_ms INTEGER NOT NULL
);
