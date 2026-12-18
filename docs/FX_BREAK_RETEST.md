> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# FX break-and-retest agent

JP SIGMA FX trades a single instrument, the Bitget GBPUSDUSDT perpetual, so the registry holds one agent. The EURUSD, USDJPY,
USDBRL, EURGBP and EURJPY agents and the multi-pair CFD coverage described in earlier versions of this document were removed.

| Agent | Signal series | Orders |
|---|---|---|
| GBPUSD (`fx-gbpusd`) | Bitget GBPUSDUSDT | The GBPUSDUSDT perpetual, Live only |

## Rules
15m impulse, consolidation zone, a candle that closes outside the zone, a shallow retest, then a rejection candle, filtered
by the closed 1h EMA 50/200 trend. Stop beyond the retest, target 2R.

Code: `app/src/main/java/com/scalper/bot/trading/FxBreakoutRetest.kt` and `backend/functions/_lib/fx-break-retest.js`.

## Orders
- Entries come only from the GBPUSD Multi-Timeframe Strategy (`FOREX:MTF_BREAK_RETEST`) on `GBPUSDUSDT`; see [Instrument and strategy status](INSTRUMENT_AND_STRATEGY_STATUS.md).
- `FxRetestCfdEngine` and the CFD routes are retained as code but have no tradable pair: `FxRetestCfdPlan.NAMED_PAIRS` is `GBPUSD` and the CFD universe is empty.
- **Server:** `POST /api/strategy/fx-scan` journals signals and never places an order.

## Scheduler
`.github/workflows/fx-scheduler.yml` runs every 15 minutes: phone watchdog check, then the scan. It needs no token: the scan
and the watchdog check are read-only and throttled per client. `GOLD_SCHEDULER_TOKEN` is now optional and only protects the weekend ranking publish and the FX-history upload.

## Data
Cross signal journal needs `TWELVE_DATA_API_KEY`, `ALPHAVANTAGE_API_KEY` or Bitget CFD access. A missing or invalid feed is
reported as `data_unavailable`, never as "no opportunity". `GET /api/market/feeds` shows feed health. See
[FX data reliability](FX_DATA_RELIABILITY.md).

## Verification status
Run `./gradlew testDebugUnitTest` (includes `FxRetestCfdPlanTest` and `FxBreakoutRetestTest`) and `cd backend && npm test` before trusting a change with Live money.
