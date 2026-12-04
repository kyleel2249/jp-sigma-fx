-- Durable experiment lineage, sealed holdout references and permanent session-specific rejections.
CREATE TABLE IF NOT EXISTS strategy_experiments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  strategy_id TEXT NOT NULL,
  strategy_version TEXT NOT NULL,
  holdout_fingerprint TEXT,
  status TEXT NOT NULL CHECK(status IN ('approve_paper','reject','quarantine')),
  score REAL NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS strategy_experiments_session_strategy ON strategy_experiments(uid,session,strategy_id,created_at DESC);
CREATE TABLE IF NOT EXISTS strategy_rejections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  strategy_id TEXT NOT NULL,
  strategy_version TEXT NOT NULL,
  holdout_fingerprint TEXT,
  reason TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(uid,session,strategy_id,strategy_version,holdout_fingerprint)
);
CREATE INDEX IF NOT EXISTS strategy_rejections_lookup ON strategy_rejections(uid,session,strategy_id);
CREATE TABLE IF NOT EXISTS trade_lifecycle (
  trade_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  entry_session TEXT NOT NULL,
  entry_time INTEGER NOT NULL,
  exit_session TEXT,
  exit_time INTEGER,
  strategy_id TEXT,
  strategy_version TEXT,
  holdout_fingerprint TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_lifecycle_uid_entry ON trade_lifecycle(uid,entry_session,entry_time);
