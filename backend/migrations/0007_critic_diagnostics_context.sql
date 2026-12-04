-- Full market and execution context for the Critic's reconciled trade ledger.
ALTER TABLE trade_lifecycle ADD COLUMN context TEXT;
CREATE TABLE IF NOT EXISTS critic_diagnostics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  trade_id TEXT NOT NULL,
  strategy_id TEXT,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(uid,trade_id)
);
CREATE INDEX IF NOT EXISTS critic_diagnostics_session_time ON critic_diagnostics(uid,session,created_at DESC);
