# Bitget market-data governance

JP SIGMA FX has one market-data instrument: GBPUSDUSDT USDT-FUTURES on Bitget. The same venue, product and symbol are mandatory for live analysis, historical collection, backtesting, forward testing, strategy evaluation and execution.

## Data captured
- Recent and historical Bitget OHLCV candles.
- Bitget public ticker, order-book and recent-fill observations.
- Closed-bar timestamps, source, symbol, timeframe and retrieval time.
- Economic-event vintages are separate informational records, never substitute price candles.

## Validation
Only completed candles are eligible. Validate timestamp ordering, duplicates, OHLC consistency, positive prices, non-negative volume, minimum history and freshness. Bitget perpetuals trade continuously; spot-FX weekend and holiday closures do not apply.

## Testing
Backtests and forward tests record venue, product, symbol, timeframe and historical range. Never combine Bitget perpetual candles with spot FX, CFDs, daily noon rates, synthetic crosses or another venue. Missing or stale Bitget data is a data-quality failure, not a strategy failure or no-opportunity result.

## Retired data
Twelve Data, Alpha Vantage, Bitget CFD, spot-FX candle feeds and daily reference-rate research are retired. Third-party FX backfill returns HTTP 410. Migration 0023 purges incompatible provider observations, caches, holds, backfill cursors and daily reference-rate snapshots while preserving execution/audit ledgers and economic-release vintages.
