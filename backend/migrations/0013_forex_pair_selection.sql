CREATE TABLE IF NOT EXISTS user_forex_pair_selection (
 uid TEXT PRIMARY KEY,
 scalp_json TEXT NOT NULL DEFAULT '[]',
 day_json TEXT NOT NULL DEFAULT '[]',
 updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_forex_pair_selection_updated ON user_forex_pair_selection(updated_at);
