# Instrument and strategy status

## Instrument
JP SIGMA FX is a dedicated **GBPUSDUSDT Bitget perpetual** system. Nothing else can open exposure:

- App: `TradingUniverse.ONLY_SYMBOL`, `GbpUsdStrategyLock`, `ForexAutoTradePolicy`, `ForexMultiTimeframeBreakRetest.SUPPORTED_PAIRS`, `RetestAgent` (one entry).
- Backend: `_lib/trading-universe.js`, `_lib/forex-policy.js`, `_lib/fx-break-retest.js` (one agent), `api/orders.js` (instrument boundary before any exchange call).
- Contextual market data (the spot FX feed and `CONTEXT_SYMBOLS` used for currency-strength context) is read-only analysis input. It is never a tradable instrument and no order path accepts it.
- `GBPUSDT` is a legacy alias of the perpetual, not a second market.

## Allowed strategy and why it fits
The only entry strategy is the **GBPUSD Multi-Timeframe Strategy** (`FOREX:MTF_BREAK_RETEST`): H4 EMA20/EMA50 bias and structural zone, H1 candle-close breakout of the zone, then an M5 retest and directional rejection.

- It reads only closed OHLC candles, which the GBPUSDUSDT perpetual provides at H1 and M5 (H4 is rebuilt from complete UTC H1 groups).
- It is restricted to the London and New York sessions, the liquid hours for GBP/USD.
- Costs are charged in its backtester (round trip 0.18 percent) and spread, slippage and exchange rules remain separate execution gates.
- Fit is structural. Whether it has a positive edge on this contract is an evidence question that only measured results can answer, see below.

## Market condition is not strategy status
These are two independent axes and neither may be derived from the other.

| Axis | Values | Meaning |
|---|---|---|
| Market condition (regime) | Trending, Ranging, Volatile (plus Low liquidity, Unknown) | What the market is doing now. Descriptive attribution of where a strategy made or lost money. |
| Strategy performance status | UNPROVEN, PROMISING, VALIDATED, FAILED | How much measured evidence the strategy has. |

Rules:
- A small or technically inconclusive sample is **UNPROVEN**, never FAILED. An UNPROVEN or PROMISING strategy is **not** an entry veto: it may collect evidence under controlled Live conditions.
- **FAILED** requires a sufficient sample with a measured performance failure. Only that can create a sticky rejection or suspend a strategy.
- A market regime never rejects a strategy and never changes its status. `ValidationRegistry.regimeRefusal` returns no refusal.
- Execution and exchange requirements stay mandatory whatever the status: the exact contract and strategy identity, London/New York session and FX market hours, fresh closed candles, spread and quote checks, risk limits, the Critic audit, Live authorization and exchange-side TP/SL.

Code: `trading/StrategyValidation.kt` (`StrategyPerformanceStatus`, `ValidationReport.performanceStatus`, `ValidationRegistry.refusal`), `trading/ForexBacktester.kt`, `backend/functions/_lib/research-lab.js` (`forwardEvaluate`), `backend/functions/_lib/strategy-rankings.js`.
