# FX break-and-retest agents

Five agents run the same deterministic rules on closed candles.

| Agent | Signal series | Orders |
|---|---|---|
| EURUSD | Bitget EURUSDUSDT | Demo, in the app |
| GBPUSD | Bitget GBPUSDUSDT | Demo, in the app |
| USDJPY | Bitget USDJPYUSDT | Demo, in the app |
| EURGBP | EURUSDUSDT / GBPUSD spot | Signal only |
| EURJPY | EURUSDUSDT x USDJPY spot | Signal only |

## Rules
15m impulse, consolidation zone, a candle that closes outside the zone, a shallow retest, then a rejection candle, filtered
by the closed 1h EMA 50/200 trend. Stop beyond the retest, target 2R.

Code: `app/src/main/java/com/scalper/bot/trading/FxBreakoutRetest.kt` and `backend/functions/_lib/fx-break-retest.js`.

## Orders
- **Demo:** the app orders a direct pair when it is ticked in Pairs to trade.
- **Live:** no orders. `RetestPolicy.LIVE_ORDERS` is `false` because the strategy has not been validated on forex. Review
  Strategy Lab and Demo results first.
- **Server:** `POST /api/strategy/fx-scan` journals signals and never places an order.

## Scheduler
`.github/workflows/fx-scheduler.yml` runs every 15 minutes: phone watchdog check, then the scan. It needs no token: the scan
and the watchdog check are read-only and throttled per client. `GOLD_SCHEDULER_TOKEN` is now optional and only protects the weekend ranking publish and the FX-history upload.

## Data
Cross agents need `TWELVE_DATA_API_KEY`, `ALPHAVANTAGE_API_KEY` or Bitget CFD access. A missing or invalid feed is
reported as `data_unavailable`, never as "no opportunity". `GET /api/market/feeds` shows feed health. See
[FX data reliability](FX_DATA_RELIABILITY.md).
