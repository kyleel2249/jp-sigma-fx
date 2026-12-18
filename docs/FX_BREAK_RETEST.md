> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# FX break-and-retest agents

Five named agents run the same deterministic rules on closed candles. Every pair in the Forex Day selection runs them too.

| Agent | Signal series | Orders, Demo and Live |
|---|---|---|
| EURUSD | Bitget EURUSDUSDT | Perpetual contract when ticked in Pairs to trade; otherwise the EURUSD Forex CFD |
| GBPUSD | Bitget GBPUSDUSDT | Perpetual contract when ticked in Pairs to trade; otherwise the GBPUSD Forex CFD |
| USDJPY | Bitget USDJPYUSDT | Perpetual contract when ticked in Pairs to trade; otherwise the USDJPY Forex CFD |
| EURGBP | EURUSDUSDT / GBPUSD spot (signal journal) | EURGBP Forex CFD |
| EURJPY | EURUSDUSDT x USDJPY spot (signal journal) | EURJPY Forex CFD |
| Any other pair | Bitget Forex CFD candles | That Forex CFD, when it is in the Forex Day selection |

## Rules
15m impulse, consolidation zone, a candle that closes outside the zone, a shallow retest, then a rejection candle, filtered
by the closed 1h EMA 50/200 trend. Stop beyond the retest, target 2R.

Code: `app/src/main/java/com/scalper/bot/trading/FxBreakoutRetest.kt` and `backend/functions/_lib/fx-break-retest.js`.

## Orders
- **Perpetual agents (EURUSD, GBPUSD, USDJPY):** the app orders the Bitget contract in Demo and Live. `RetestPolicy.LIVE_ORDERS` is `true`; set it to `false` to return them to Demo only. The contract must be ticked in Pairs to trade.
- **Forex CFD engine (every CFD pair, including EURGBP and EURJPY):** `FxRetestCfdEngine` reads the CFD's own closed 15m and 1h candles and sends a confirmed setup to `POST /api/orders/forex-cfd`, in Demo and Live. The route's own gates still apply: server pair selection, London/New York session, news calendar, quote age and spread, margin and lot rules, exposure limits, one position per instrument, exchange-attached TP/SL, and the Live enablement flags. The server accepts Live only, so Demo CFD orders are currently refused (known gap).
- **Pair coverage:** the engine scans every pair in the Forex Day selection (tick **All Day** for every listed CFD) and trades only pairs you have selected. It never adds a named pair to the selection; a named agent whose pair is not ticked in Day stays idle (`FxRetestCfdPlan.missingNamed` is informational and changes no selection). Switch a named agent off in Retest to stop it.
- **One setup, one order:** a pair whose perpetual agent is on and whose contract is ticked is left to that agent. After an order the engine skips that pair for an hour, and a candle is never retried.
- **Per-agent control:** each agent id (`fx-eurusd`, `fx-eurgbp`, `fx-<pair>`) has its own Off / Demo / Live switch under Agent permissions.
- **Server:** `POST /api/strategy/fx-scan` journals signals and never places an order.

## Scheduler
`.github/workflows/fx-scheduler.yml` runs every 15 minutes: phone watchdog check, then the scan. It needs no token: the scan
and the watchdog check are read-only and throttled per client. `GOLD_SCHEDULER_TOKEN` is now optional and only protects the weekend ranking publish and the FX-history upload.

## Data
Cross signal journal needs `TWELVE_DATA_API_KEY`, `ALPHAVANTAGE_API_KEY` or Bitget CFD access. A missing or invalid feed is
reported as `data_unavailable`, never as "no opportunity". `GET /api/market/feeds` shows feed health. See
[FX data reliability](FX_DATA_RELIABILITY.md).

## Verification status
The CFD engine was written without a local build. Run `./gradlew testDebugUnitTest` (includes `FxRetestCfdPlanTest`) and a Demo session before trusting it with Live money. The phone's log shows `[RETEST CFD]`, `[DEMO OPEN]` and `[LIVE ORDER ACCEPTED]` lines for it. The perpetual path still logs EURGBP and EURJPY signals as "not ordered"; the CFD engine orders them.
