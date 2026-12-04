-- Session-aware independent strategy auditing and lifecycle metadata.
CREATE TABLE IF NOT EXISTS critic_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  strategy_id TEXT NOT NULL,
  score REAL NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('approve_paper','reject','quarantine')),
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS critic_audits_uid_session_time ON critic_audits(uid,session,created_at DESC);
CREATE INDEX IF NOT EXISTS critic_audits_strategy ON critic_audits(strategy_id,session);
