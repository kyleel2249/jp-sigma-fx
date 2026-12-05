CREATE TABLE IF NOT EXISTS user_trading_pairs (
  uid TEXT PRIMARY KEY,
  symbols_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
