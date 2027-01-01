-- Audit trail of manual Demo wallet edits and resets. Virtual money only; no row here relates to an exchange account.
CREATE TABLE IF NOT EXISTS demo_wallet_events (
  uid TEXT NOT NULL,
  event_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('set_balance','set_equity','reset')),
  amount_usdt REAL NOT NULL,
  balance_before_usdt REAL NOT NULL,
  balance_after_usdt REAL NOT NULL,
  positions_discarded INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (uid, event_id)
);
CREATE INDEX IF NOT EXISTS idx_demo_wallet_events_recent ON demo_wallet_events(uid, created_at DESC);
