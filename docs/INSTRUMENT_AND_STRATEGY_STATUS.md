# Instrument and strategy status

## Active contract
- Venue: Bitget.
- Product: USDT-FUTURES.
- Symbol: GBPUSDUSDT.
- No other instrument is eligible for new entries or strategy testing.

## Active strategy
Two entry strategies are permitted: the GBPUSD Multi-Timeframe Strategy (FOREX:MTF_BREAK_RETEST) and the Momentum Scalper (FOREX:SCALP_EMA_MOMENTUM, M5 EMA trend with an M1 pullback). Both may trade LONG or SHORT. The multi-timeframe strategy uses H4 bias and structural zones, H1 closed-candle breakout and M5 retest/rejection.

## Data-source invariant
All market prices, candles, volume, order-book and tape observations used by live analysis, historical analysis, backtesting, forward testing and execution context originate from Bitget. Spot-FX, CFD, monthly reference-rate and third-party price feeds are not market-data inputs. No stale or cross-provider cache may be used.

Economic calendars and news remain separate informational context. They are not substitute market prices and do not create an independent entry decision.
