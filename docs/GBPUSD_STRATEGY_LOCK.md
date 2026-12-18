# GBPUSD / GBPUSDT strategy lock

GBPUSD, GBPUSDT (the legacy name of the `GBPUSDUSDT` perpetual) and the GBPUSD CFD (`GBPUSD`, `GBPUSD.s`, ...) trade **one strategy only**:
the **GBPUSD Multi-Timeframe Strategy** (`FOREX:MTF_BREAK_RETEST`): H4 EMA20/EMA50 bias and structural zone, H1 close beyond the zone,
M5 retest and rejection, 2R from structural invalidation (`ForexMultiTimeframeBreakRetest`, run by `ForexAgentCycleRunner`).

Every other strategy is disabled for these symbols. Nothing was deleted: the other strategies are unchanged and keep trading every other pair.

## Where the lock applies

| Layer | Place | Effect |
| --- | --- | --- |
| Shared rule | `GbpUsdStrategyLock.kt`, `forex-policy.js` (`gbpUsdStrategyRefusal`) | one definition of "GBP/USD" and of the one allowed strategy id |
| Order gate (device) | `ForexAutoTradePolicy.refusal` (Live, `ExecutionRouter`), `ExecutionRepository.automatedRefusal` (every automated order, any mode) | non-MTF automated orders for GBP/USD are refused |
| Order gate (server) | `api/orders.js`, `api/orders/forex-cfd.js` | HTTP 403 `gbpusd_strategy_locked` before any other check |
| Scanners | 15m strategy cycle and pure strategy (`inUniverse`), Day and Scalping departments, Day styles, FX retest agent (`scanRetest`), CFD retest engine, Forex scalp runner | GBP/USD is skipped, so disabled strategies do not evaluate it or spend requests on it |
| MTF runner | `scanForexCfd` | GBPUSD CFD and the GBPUSDUSDT perpetual (from the Day pair selection) always get a turn |

Manual orders (no agent, bot or strategy id) and all other pairs are not limited.

## Behaviour details

- `GBPUSDT` is canonicalised to `GBPUSDUSDT` before any exchange call (Bitget has no `GBPUSDT` contract).
- One order per confirming M5 candle and none while a Live order already holds the symbol (`ALREADY_HANDLED`, `POSITION_OPEN` in the cycle report).
- To trade the perpetual, select `GBPUSDUSDT` (or `GBPUSDT`) in the Day pairs; to trade the CFD, select `GBPUSD` in the Forex Day pairs.

## Tests

- Backend: `backend/test/gbpusd-strategy-lock.test.js` (`npm test` in `backend/`).
- Device: `GbpUsdStrategyLockTest`, `ForexAutoTradePolicyTest` (run by CI: `:app:testDebugUnitTest`).
