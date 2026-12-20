-- Candidate-first Bitget candle ingestion. Active history is only changed after a whole batch passes validation.
CREATE TABLE IF NOT EXISTS fx_candle_candidate (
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
  batch_id TEXT NOT NULL,
  PRIMARY KEY (batch_id, candle_at)
);
CREATE INDEX IF NOT EXISTS idx_fx_candle_candidate_batch ON fx_candle_candidate(batch_id);
CREATE TABLE IF NOT EXISTS fx_candle_ingestion_audit (
  batch_id TEXT PRIMARY KEY,
  pair TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  provider TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  candle_count INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fx_candle_ingestion_audit_time ON fx_candle_ingestion_audit(pair, timeframe, fetched_at DESC);
