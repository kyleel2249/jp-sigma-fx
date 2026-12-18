# Take-profit only (stop-losses off)

Stop-losses are switched off everywhere orders are placed or managed. Take-profit orders are unchanged.

## What is off
- Backend `/api/orders` (live): `presetStopLossPrice` is no longer sent with the entry (market or post-only).
- The legacy simulated-exchange table and on-device Demo wallet have been removed.
- `/api/positions/trailing-stop` and `/tpsl`: place nothing and answer `200 {ok:true, placed:false}`. Older app builds repair a
  missing stop through this route and market-close the position after three refusals, so a refusal would close positions
  until the app is updated. Their log will say a stop was placed; none was.
- Server guardian (`dept-run`): places nothing.
- `/api/health`: reports `stopLossEnabled:false`, `trailingProtection:"take_profit_only"`, `tpslGuardianEnabled:false`. CI's deploy verification expects exactly this.
- Android: device execution omits the stop; the live position manager no longer places, repairs or trails stops and no
  longer closes a position for lacking one or for a setup invalidation; the on-phone Demo manager no longer stops out.

## What stays
- `slPercent` is still sent and validated. It is the risk distance used to size the order (risk budget / stop distance),
  so positions stay bounded, and it feeds reward-to-risk checks. It is never placed as an order.
- The time exit (only in profit) and the take-profit ladder remain part of the strategy research model; they do not create local simulated fills.
- Strategy research code (backtests, shadow desk, rankings) still models a stop distance as its unit of risk.

## Switches
- Backend: `STOP_LOSS_ENABLED` in `backend/wrangler.toml` (`"false"`). Only the exact string `true` re-enables stops.
- Android: `EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY` in `IntelligentTrailingStop.kt`.
Turn both back on together. If only one side is on, the other will refuse or ignore stop requests.

## Risk
Without a stop a losing position stays open until it hits take-profit, is closed manually, or is liquidated. The account
uses cross margin, so one position that keeps moving against you can draw on the whole balance. Keep leverage low.
