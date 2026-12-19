# Active Forex strategy catalog

JP SIGMA FX has one active instrument and one entry strategy.

| Instrument | Strategy | Timeframes | Status |
|---|---|---|---|
| GBPUSDUSDT Bitget USDT-FUTURES | GBPUSD Multi-Timeframe Strategy (FOREX:MTF_BREAK_RETEST) | H4 / H1 / M5 | Sole permitted entry strategy |

The strategy uses H4 bias and structural zones, an H1 candle-close breakout, and an M5 retest with directional rejection. Every timeframe is sourced from Bitget GBPUSDUSDT USDT-FUTURES.

All other FX scalping, 15m/1h retest, spot-FX, CFD and multi-pair strategies are retired or disabled. They cannot generate orders, compete with the MTF strategy, or supply substitute market prices.

Backtesting, forward testing and live decisions use the same Bitget instrument and price basis. Missing or stale data is DATA UNAVAILABLE, not strategy failure.
