-- Informational qualification history for the Bitget candle maintenance pipeline.
-- This state is never consulted by trade execution or the live feed.
CREATE TABLE IF NOT EXISTS fx_data_pipeline_qualification (
  pair TEXT NOT NULL,
  provider TEXT NOT NULL,
  last_cycle_date TEXT,
  consecutive_clean_cycles INTEGER NOT NULL DEFAULT 0,
  total_clean_cycles INTEGER NOT NULL DEFAULT 0,
  total_failed_cycles INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL DEFAULT 'not_run',
  last_error TEXT,
  last_run_at INTEGER,
  qualified_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(pair, provider)
);
