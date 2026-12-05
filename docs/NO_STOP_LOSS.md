# Take-profit only (stop-losses off)

Stop-losses are switched off everywhere orders are placed or managed. Take-profit orders are unchanged.

## What is off
- Backend `/api/orders` (live): `presetStopLossPrice` is no longer sent with the entry (market or post-only).
- Backend Demo exchange: no stop is stored (`stop_loss = 0`) or simulated; positions close on take-profit only.
- `/api/positions/trailing-stop` and `/tpsl`: refuse with `409 stop_losses_disabled`.
- Server guardian (`dept-run`): places nothing.
- `/api/health`: reports `stopLossEnabled:false`, `trailingProtection:"take_profit_only"`, `tpslGuardianEnabled:false`. CI's deploy verification expects exactly this.
- Android: device execution omits the stop; the live position manager no longer places, repairs or trails stops and no
  longer closes a position for lacking one or for a setup invalidation; the on-phone Demo manager no longer stops out.

## What stays
- `slPercent` is still sent and validated. It is the risk distance used to size the order (risk budget / stop distance),
  so positions stay bounded, and it feeds reward-to-risk checks. It is never placed as an order.
- Simulated liquidation in the on-phone Demo, the time exit (only in profit) and the take-profit ladder.
- Strategy research code (backtests, shadow desk, rankings) still models a stop distance as its unit of risk.

## Switches
- Backend: `STOP_LOSS_ENABLED` in `backend/wrangler.toml` (`"false"`). Only the exact string `true` re-enables stops.
- Android: `EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY` in `IntelligentTrailingStop.kt`.
Turn both back on together. If only one side is on, the other will refuse or ignore stop requests.

## Risk
Without a stop a losing position stays open until it hits take-profit, is closed manually, or is liquidated. The account
uses cross margin, so one position that keeps moving against you can draw on the whole balance. Keep leverage low.
