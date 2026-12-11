-- Per-day, per-table D1 usage written by functions/_lib/d1-guard.js (best effort, at most a few rows a minute).
CREATE TABLE IF NOT EXISTS d1_usage_daily (
  day TEXT NOT NULL,
  table_name TEXT NOT NULL,
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_written INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  shed INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, table_name)
);
