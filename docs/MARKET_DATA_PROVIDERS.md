# Market data: Bitget only

JP SIGMA FX has one executable instrument: **GBPUSDUSDT USDT-FUTURES on Bitget**. There is no Twelve Data, Alpha Vantage, spot-FX, or CFD price-data fallback.

## Source-of-truth rules

| Workload | Required source |
|---|---|
| Live prices, candles, volume, tickers and order book | Bitget public USDT-FUTURES market endpoints |
| Trade tape and order-flow observations | Bitget public fills / market stream |
| Historical candle collection | Bitget USDT-FUTURES recent and history-candles endpoints |
| Backtesting and walk-forward tests | Persisted Bitget GBPUSDUSDT OHLCV only |
| Forward testing and live strategy analysis | Live Bitget GBPUSDUSDT observations only |
| Orders, fills, positions and reconciliation | Bitget account/execution endpoints |

The GBPUSD Multi-Timeframe Strategy consumes the same Bitget contract at H4, H1 and M5. No strategy, research job, test runner or execution component may substitute spot-FX reference prices, CFD prices, synthetic crosses, stale third-party caches, or another exchange's candles.

## Freshness and integrity

Only closed candles are eligible for decisions. Validate monotonic timestamps, OHLC consistency, positive prices, non-negative volume, minimum history and freshness before analysis. If Bitget is unavailable or stale, report data_unavailable and abstain; never silently use another provider or treat missing data as a no-opportunity signal.

Historical and forward-test records retain source, instrument, timeframe and observation time. Never mix price bases in a backtest or performance report.

## Retired components

Twelve Data and Alpha Vantage credentials, quota controls, backfill workflows and ingestion routes are retired. The legacy third-party FX backfill endpoint returns HTTP 410. Historical research must be rebuilt from Bitget candle history, not daily noon FX reference rates.
