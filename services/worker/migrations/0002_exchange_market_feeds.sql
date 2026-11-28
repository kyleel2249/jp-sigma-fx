-- Restrict market data and demo positions to the selected USDT perpetual contracts.
DROP INDEX IF EXISTS positions_one_open_per_symbol_idx;
CREATE UNIQUE INDEX positions_one_open_per_symbol_idx
  ON positions(uid,mode,venue,symbol) WHERE status='OPEN';

-- Keep one latest quote per venue/symbol. This bounds D1 storage permanently.
DELETE FROM market_ticks
WHERE id NOT IN (
  SELECT MAX(id) FROM market_ticks GROUP BY provider,symbol
);
CREATE UNIQUE INDEX IF NOT EXISTS market_ticks_venue_symbol_unique_idx
  ON market_ticks(provider,symbol);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0002_exchange_market_feeds');
