-- Long-run daily FX history (research only) and the stored result of the offline analysis.
-- fx_daily holds one validated close per pair and calendar date. fx_analysis_snapshot holds the latest report per pair/kind,
-- produced by backend/scripts/fx-history-research.mjs (walk-forward work is too heavy for a Worker request).
CREATE TABLE IF NOT EXISTS fx_daily (
  pair TEXT NOT NULL,
  date TEXT NOT NULL,
  close REAL NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (pair, date)
);
CREATE TABLE IF NOT EXISTS fx_analysis_snapshot (
  pair TEXT NOT NULL,
  kind TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  rows INTEGER NOT NULL,
  first_date TEXT,
  last_date TEXT,
  report_json TEXT NOT NULL,
  PRIMARY KEY (pair, kind)
);
