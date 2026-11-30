-- Configurable simulated starting equity for each user's DEMO account.
-- Existing accounts retain the original $10,000 default.
ALTER TABLE account_state ADD COLUMN demo_starting_equity_i INTEGER NOT NULL DEFAULT 100000000000000
  CHECK (demo_starting_equity_i >= 10000000000 AND demo_starting_equity_i <= 10000000000000000);
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0009_demo_equity_settings');
