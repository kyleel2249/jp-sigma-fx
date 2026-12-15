-- One aggregate row per UTC day keeps per-isolate D1 usage refreshes cheap.
-- Per-table detail remains in d1_usage_daily for diagnostics and history.
CREATE TABLE IF NOT EXISTS d1_usage_totals (
  day TEXT PRIMARY KEY,
  rows_read INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
