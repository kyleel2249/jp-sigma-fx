# GBPUSDUSDT perpetual: dedicated strategy lock

JP SIGMA FX is now dedicated to the Bitget `GBPUSDUSDT` perpetual. The legacy alias `GBPUSDT` is normalized to the canonical `GBPUSDUSDT` contract. No spot pair, CFD, other FX perpetual, crypto, metal or index is eligible for new entries.

Exactly two strategies are permitted: the **GBPUSD Multi-Timeframe Strategy** (`FOREX:MTF_BREAK_RETEST`) and the **Momentum Scalper** (`FOREX:SCALP_EMA_MOMENTUM`, M5 EMA trend with an M1 pullback). Both may trade LONG or SHORT.

The scalper is implemented by `ForexScalpStrategy`. The day strategy is implemented by `ForexMultiTimeframeBreakRetest` and run by `ForexAgentCycleRunner`:

- H4 EMA20/EMA50 directional bias and structural zone.
- H1 candle must close beyond the H4 zone; wick-only breaks do not qualify.
- M5 retest and directional rejection candle confirm the entry.
- The strategy signal and its closed-candle evidence are validated again at the server order boundary.

## Enforcement

| Layer | Enforcement |
|---|---|
| Android instrument universe | `TradingUniverse` always returns only `GBPUSDUSDT`; old selections cannot widen it |
| Android strategy selection | `GbpUsdStrategyLock.allows` admits only the two approved strategies on GBPUSDUSDT |
| Android execution | `ForexAutoTradePolicy` blocks every other instrument and any strategy other than these two |
| Backend order universe | `trading-universe.js` always resolves to `GBPUSDUSDT` |
| Backend strategy validation | Only `FOREX:MTF_BREAK_RETEST` and `FOREX:SCALP_EMA_MOMENTUM` can pass the automated GBPUSD contract route |
| CFD / spot routes | CFD orders are refused; spot-FX order validation always refuses |
| Legacy signal scanner | The separate 15m/1h retest-agent scanner is disabled |
| Research | Backtest, forward-test and scheduled research symbol resolution are pinned to `GBPUSDUSDT` |

## Session and management behaviour

- Automated entries are allowed in any session (Asia, London, New York), with no gaps from Sunday 17:00 to Friday 17:00
  New York. Asia-Pacific is every hour of that week outside London and New York. Entries pause at the weekend.
- Existing positions on other instruments are not liquidated by this policy; they remain close/manage-only through existing position-management paths.
- Correlated FX pairs may still be used as market context. They are not tradable instruments and cannot create order intents.
- The app retains its existing execution, audit, quote freshness, spread/slippage, reconciliation and position-management architecture.

## Tests

Backend tests cover the instrument catalogue, order policy, signal journal, research symbol resolver and disabled CFD/spot paths. Android tests cover the fixed universe, instrument catalogue, strategy support, session policy and research selection.
