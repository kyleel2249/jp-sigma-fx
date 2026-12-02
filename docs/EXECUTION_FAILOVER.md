# Execution routing, failover and reconnection

Live orders normally go through the backend (`/api/orders`). When the backend cannot carry an order, the app can place it
directly on Bybit or Bitget with the API keys saved in the on-device vault, then reconcile and report it back once the
backend returns.

## Components (`app/src/main/java/com/scalper/bot/trading`)

| File | Role |
|---|---|
| `BackendHealthMonitor` | Probes `/api/health`, classifies ONLINE / DEGRADED / OFFLINE, retries with exponential backoff (2 s to 64 s), re-probes when the network returns, announces a reconnect. |
| `ExecutionRouter` | Chooses the route per order, runs the safety gate, keeps the ledger, reconciles and syncs in a background loop. |
| `DirectExchange` / `DirectSigner` | Signed Bybit v5 and Bitget v2 order, lookup and position calls (mirrors `backend/functions/api/orders.js`). |
| `OrderLedger` | Durable record of every live intent. One active order per symbol and venue, 20 s cooldown, one idempotency key for both routes. |
| `SafetyGate` | Independent risk layer evaluated for every order whatever the route; critical failures suspend new trades. |
| `ui/screens/ExecutionStatusBar` | Backend state, route, suspension and reconciliation status on every tab. |

## When does it fail over?

The backend is tried first whenever it is configured and not OFFLINE. The router falls back to the direct route only when
the order **provably did not reach the exchange**:

- the backend is OFFLINE, not configured, or the request failed with a DNS, connect or TLS error;
- the backend returned a non-JSON 5xx or 429 (a gateway error page rather than a trading decision);
- the user is not signed in to the backend (direct needs no sign-in).

It never falls back when:

- the backend answered with a JSON decision (a risk refusal, `live_execution_not_enabled`, an exchange rejection): that is
  an answer, not an outage;
- the outcome is **ambiguous**: a timeout after the request was sent, HTTP 504/524, or `exchange_unreachable`. The order
  may exist. It is marked `AMBIGUOUS`, trading pauses (safety gate: unresolved orders) and it is resolved by looking the
  client order id up on the exchange (`/api/orders/status` for the backend route, a signed lookup for the direct route).
  It is never resubmitted.

## Direct-route rules

- Requires `TradingSettings.directFallback` (default on) and saved vault keys for that venue (Bitget also needs the passphrase).
- Contract rules (tick, step, limits, max leverage) come from `InstrumentRepository`; sizing uses `OrderMath`, the same maths as the backend.
- Leverage is set explicitly before the order; take-profit and stop-loss are attached to the order itself (exchange-side).
- The local `RiskGuard` (kill switch, weekend guard, caps, reward-to-risk) and the `SafetyGate` run before sending.

## After a reconnect

`BackendHealthMonitor.onReconnect` triggers an immediate maintenance pass; a 10 s loop also runs it, with a full
reconcile every 30 s:

1. Orders of unknown outcome are resolved by client order id (Found = confirmed or rejected, NotFound after 60 s = rejected).
2. Open positions are read from the account each route traded on and checked for exchange-side SL/TP (a missing one latches a suspension until you resume).
3. Ledger entries whose position is gone are marked closed.
4. Direct-routed orders are posted to `/api/ledger/sync` (idempotent on the client id).

## Known limits

- **Two accounts.** The backend trades with server-side keys; the direct route uses the keys on the device. They may be different exchange accounts. Each order records its route (`backend` or `direct-<exchange>`) and reconciliation checks the matching account.
- **Realised PnL** of positions closed by TP/SL is not read back, so the daily-loss and loss-streak limits only see PnL recorded elsewhere in the app.
- **MT5** has no live execution: there is no bridge protocol in this repository and the router refuses MT5 live orders with a clear message. A proposed bridge contract (JSON over `wss`, `place`/`status`/`positions` with the client order id as idempotency key) is the next step and needs the bridge's real message format.
- Not yet exercised against live exchanges. Unit tests use fake HTTP and hand-written payloads only; run on testnet or with the minimum size before relying on it.
