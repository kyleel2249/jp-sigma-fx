# End-to-end execution verification

An order counts as executed only when Bitget reports a fill. Each order gets a run (table `execution_runs`) with a status, timestamp and failure reason per stage.

| Stage | Passes when |
|---|---|
| Market data | Bitget answered the price read used for the order |
| Signal | The app reported the H1 breakout, M5 retest and rejection (app evidence; the server does not recompute it) |
| Strategy validation | The server accepted the strategy and side |
| Order submission | Bitget accepted the place-order call |
| Exchange confirmation | Order detail shows a filled quantity |
| Position management | The position is seen on Bitget with its required TP (and SL when enabled) |
| Trade closure | Bitget position history shows the close |
| Reconciliation | Entry and closing fills match the position size and P&L |

Statuses: PASSED, FAILED, PENDING, NOT_REACHED, NOT_OBSERVED (orders sent directly by the phone). Outcome VERIFIED needs all eight PASSED.

## API

- `GET /api/verification`: runs and per-stage totals.
- `POST {"action":"advance"}`: re-check open runs against Bitget. Never places or cancels orders.
- `POST {"action":"probe"}`: test market-data and signed reads. Places no order.
- `POST {"action":"blocked", ...}`: record an order stopped on the phone.

The app shows this on the Trade screen under "End-to-end verification". Runs advance while the app is running or when "Check Bitget now" is pressed. Forward tests place no orders, so they never count towards this proof.

Apply `backend/migrations/0027_execution_verification.sql` (CI does this on deploy).

## Orders sent from the phone

When Bitget refuses the server (`bitgetEgressBlocked`), the server is in live mode and "Device execution" is on, the app sends the entry to Bitget itself. It applies the strategy, contract, side, weekend and session rules first, never resubmits, and runs the same eight stages on the phone from Bitget's replies (`PhoneVerifier.kt`). These runs are kept on the phone and checked while the app runs. "Test reads (no order)" shows whether Bitget accepts the phone before any order is sent.

The server is not in the path: a server-side kill switch takes effect only once the app's next health check sees it.
