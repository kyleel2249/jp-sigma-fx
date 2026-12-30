# Forex runtime and validation

Only GBPUSDUSDT USDT-FUTURES on Bitget is eligible for entries, analysis, backtesting, forward testing and strategy journaling.

Two entry strategies are permitted: the GBPUSD Multi-Timeframe Strategy (FOREX:MTF_BREAK_RETEST) and the Momentum Scalper (FOREX:SCALP_EMA_MOMENTUM, M5 EMA trend with an M1 pullback). Both may trade LONG or SHORT. The multi-timeframe strategy uses H4 directional bias and structural zone, H1 candle-close breakout, then M5 retest and directional rejection.

Android live analysis and strategy evaluation use MarketRepository and Bitget v2 market endpoints. BacktestData uses the same repository for recent and historical Bitget pages and stores closed candles for repeatable runs. Forward testing consumes fresh Bitget observations for the same instrument. Backend market-derived context also reads Bitget daily candles.

A missing, malformed or stale Bitget response is DATA UNAVAILABLE. It is not a strategy failure, no-opportunity result or permission to use another provider. Spot-FX and CFD price feeds are not valid substitutes.
