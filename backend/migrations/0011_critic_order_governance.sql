-- Order-level Critic review (one row per automated order, Demo and Live) with the evidence-family ballot kept for audit,
-- and explicit owner reinstatements, the only way a rejected strategy version can be used or evolved again.
CREATE TABLE IF NOT EXISTS critic_order_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  client_order_id TEXT,
  mode TEXT NOT NULL,
  session TEXT NOT NULL,
  strategy_id TEXT,
  strategy_version TEXT,
  symbol TEXT,
  direction TEXT,
  decision TEXT NOT NULL CHECK(decision IN ('approved','refused','observed')),
  enforced INTEGER NOT NULL CHECK(enforced IN (0,1)),
  ballot_hash TEXT NOT NULL,
  ballot TEXT NOT NULL,
  checks TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS critic_order_reviews_lookup ON critic_order_reviews(uid,created_at DESC);
CREATE INDEX IF NOT EXISTS critic_order_reviews_strategy ON critic_order_reviews(uid,strategy_id,created_at DESC);

CREATE TABLE IF NOT EXISTS strategy_reinstatements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  strategy_id TEXT NOT NULL,
  strategy_version TEXT NOT NULL,
  reason TEXT NOT NULL,
  reinstated_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS strategy_reinstatements_lookup ON strategy_reinstatements(uid,session,strategy_id,strategy_version,created_at DESC);
