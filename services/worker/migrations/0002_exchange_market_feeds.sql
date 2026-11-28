-- Restrict market data and demo positions to the selected USDT perpetual contracts.
DROP INDEX IF EXISTS positions_one_open_per_symbol_idx;
CREATE UNIQUE INDEX positions_one_open_per_symbol_idx
  ON positions(uid,mode,venue,symbol) WHERE status='OPEN';

CREATE INDEX IF NOT EXISTS market_ticks_venue_symbol_time_idx
  ON market_ticks(provider,symbol,event_time DESC,id DESC);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0002_exchange_market_feeds');
