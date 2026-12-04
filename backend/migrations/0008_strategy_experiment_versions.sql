-- Append-only experiment lineage: every candidate version, parent, session and sealed holdout is retained.
CREATE TABLE IF NOT EXISTS strategy_experiment_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  strategy_id TEXT NOT NULL,
  strategy_version TEXT NOT NULL,
  parent_version TEXT NOT NULL,
  holdout_fingerprint TEXT NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('proposed','training','validation','reject','quarantine')),
  reason TEXT,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(uid,session,strategy_id,strategy_version,holdout_fingerprint)
);
CREATE INDEX IF NOT EXISTS strategy_experiment_versions_lineage ON strategy_experiment_versions(uid,session,strategy_id,created_at DESC);
CREATE INDEX IF NOT EXISTS strategy_experiment_versions_holdout ON strategy_experiment_versions(uid,holdout_fingerprint);
