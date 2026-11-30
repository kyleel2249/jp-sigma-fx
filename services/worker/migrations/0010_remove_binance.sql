-- Decommission Binance and remove its cached market catalogue, watchlists and exchange authorizations.
DELETE FROM market_watchlist WHERE venue='BINANCE';
DELETE FROM market_ticks WHERE provider='BINANCE';
DELETE FROM market_instruments WHERE venue='BINANCE';
DELETE FROM market_catalog_sync WHERE venue='BINANCE';
DELETE FROM live_trading_authorizations WHERE venue='BINANCE';
DELETE FROM live_exchange_connections WHERE venue='BINANCE';
DELETE FROM testnet_execution_intents WHERE venue='BINANCE';
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0010_remove_binance');
