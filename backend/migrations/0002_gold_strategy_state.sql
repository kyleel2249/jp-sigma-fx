-- Durable Gold strategy state and idempotent signal journal.
CREATE TABLE IF NOT EXISTS strategy_state (
  agent_id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  state_json TEXT NOT NULL,
  last_scan_at INTEGER NOT NULL,
  last_candle_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS strategy_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signal_key TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  decision TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_strategy_signals_agent_created
  ON strategy_signals (agent_id, created_at DESC);
