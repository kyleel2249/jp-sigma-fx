-- Explicit governance gate for any automated Live strategy. Paper approval alone is insufficient.
CREATE TABLE IF NOT EXISTS live_strategy_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  strategy_id TEXT NOT NULL,
  strategy_version TEXT NOT NULL,
  holdout_fingerprint TEXT NOT NULL,
  approved INTEGER NOT NULL CHECK(approved IN (0,1)),
  approved_by TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  expires_at INTEGER,
  UNIQUE(uid,session,strategy_id,strategy_version,holdout_fingerprint)
);
CREATE INDEX IF NOT EXISTS live_strategy_approvals_lookup ON live_strategy_approvals(uid,session,strategy_id,strategy_version,holdout_fingerprint,approved);
