-- Remove optional user-facing journal and custom watchlist storage.
-- Orders and positions remain intact because they are required for execution safety,
-- position protection, and recovery/reconciliation.
DROP TABLE IF EXISTS trade_journal;
DROP TABLE IF EXISTS market_watchlist;
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0011_remove_journal_watchlist');
