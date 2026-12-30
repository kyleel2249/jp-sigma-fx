# Trading universe

JP SIGMA FX trades only the approved Bitget USDT-FUTURES instruments GBPUSDUSDT and XAUUSDT (Gold).

- Entries, scanning, strategy evaluation, research and signal journaling are restricted to GBPUSDUSDT and XAUUSDT.
- XAUTUSDT (tokenised gold), every other metal, crypto, unapproved FX pair, spot-FX and CFD instruments are excluded.
- GBPUSDUSDT uses the GBPUSD Multi-Timeframe Strategy (FOREX:MTF_BREAK_RETEST) and Momentum Scalper (FOREX:SCALP_EMA_MOMENTUM).
- XAUUSDT uses the Gold H4/H1/M5 Break-and-Retest Day strategy (GOLD:MTF_BREAK_RETEST) and Gold M5/M1 EMA Momentum Scalper (GOLD:SCALP_EMA_MOMENTUM).
- Each assigned strategy may trade LONG or SHORT when its own completed-candle conditions qualify.
- Automated entries follow each strategy setup in every FX-week session (Asia, London, New York). Gold and GBPUSD use Bitget USDT-FUTURES market data and the shared risk, order, reconciliation and audit pipeline.
- Missing or stale Bitget data causes DATA UNAVAILABLE; no third-party price fallback is permitted.
- Legacy CFD and spot order routes remain hard-disabled.
