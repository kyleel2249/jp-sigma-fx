# Execution routing, failover and reconnection

Live orders normally go through the backend (`/api/orders`). When the backend cannot carry an order, the app can place it
directly on Bybit or Bitget with the API keys saved in the on-device vault, then reconcile and report it back once the
backend returns.

## Components (`app/src/main/java/com/scalper/bot/trading`)

| File | Role |
|---|---|
| `BackendHealthMonitor` | Probes `/api/health`, classifies ONLINE / DEGRADED / OFFLINE, retries with jittered exponential backoff (2 s to 64 s), re-probes when the network changes or the app returns to the foreground, announces a reconnect. |
| `ExecutionRouter` | Chooses the route per order, runs the safety gate, keeps the ledger, reconciles and syncs in a background loop. |
| `DirectExchange` / `DirectSigner` | Signed Bybit v5 and Bitget v2 order, lookup and position calls (mirrors `backend/functions/api/orders.js`). |
| `OrderLedger` | Durable record of every live intent. One active order per symbol and venue, 20 s cooldown, one idempotency key for both routes. |
| `SafetyGate` | Independent risk layer evaluated for every order whatever the route; critical failures suspend new trades. |
| `ui/screens/ExecutionStatusBar` | Backend state, route, suspension and reconciliation status on every tab, with a Retry button. |

## Backend health monitoring

The monitor runs one probe loop for the life of the process.

- **What counts as healthy.** HTTP 200 with a JSON body that does not say `"ok": false`. An HTML 200 (captive portal, or a static
  fallback served when the Functions are not deployed) is a failure.
- **States.** One failed probe is DEGRADED (orders still use the backend). Two consecutive failures are OFFLINE. A 200 slower
  than 2.5 s is DEGRADED. UNKNOWN (cold start) is treated as usable.
- **Probe timeout.** 6 s, well under the HTTP client's 15 s call timeout, so an outage is noticed quickly.
- **Polling.** ONLINE every 15-17 s, DEGRADED/UNKNOWN every 6 s, OFFLINE with exponential backoff 2 s, 4 s ... capped at 64 s plus up
  to 20% jitter. With no backend configured the monitor checks once a minute (nothing to probe).
- **Burst protection.** Probes are at least 1 s apart however many kicks arrive.

### Reconnection triggers

Besides the timer, the monitor re-probes immediately when:

1. the device's default network becomes available or is lost (`ConnectivityManager` callback; needs the
   `ACCESS_NETWORK_STATE` permission, declared in the manifest);
2. any activity resumes and the last check is older than 5 s (timers are delayed in the background and under Doze);
3. the router reports a network-level order failure, or a market-data request to the backend throws;
4. the user taps Retry in the status bar.

On a network change and when the backend is declared OFFLINE, idle pooled HTTP connections are evicted so the next attempt does
not reuse a socket that died silently.

When a probe succeeds after OFFLINE (or after two failures), `onReconnect` fires once and `reconnects` / `lastReconnectAt`
are updated.

### Market data while the backend is down

`MarketRepository` skips the backend attempt entirely while the monitor says OFFLINE and reads the public Bybit/Bitget endpoints
directly, so a dead backend does not add its connect timeout to every price, candle or depth request. Traffic returns to the
backend as soon as the monitor reconnects.

## When does it fail over?

The backend is tried first whenever it is configured and not OFFLINE. The router falls back to the direct route only when
the order **provably did not reach the exchange**:

- the backend is OFFLINE, not configured, or the request failed with a DNS, connect or TLS error;
- the backend returned a structured, retry-safe preflight infrastructure/configuration response that proves no order-create request was sent (for example missing server credentials, invalid venue endpoint, unavailable ticker, or rejected contract sizing).
- the user is not signed in to the backend (direct needs no sign-in).

It never falls back when:

- the backend answered with an authoritative risk or authorization decision, including portfolio exposure refusal or an inability to verify open positions. These conditions must not be bypassed by a direct route;
- the backend global Live kill switch is off or it returned HTTP 429; direct routing must not bypass a policy gate or rate limit;
- the backend reports an exchange order-create rejection or any other response whose execution stage is not provably pre-submit;
- the outcome is **ambiguous**: any unstructured HTTP 5xx (including HTML 500/502/503), HTTP 504/524, a timeout after the request was sent, or `exchange_unreachable`. A generic 5xx is not proof that the exchange side-effect did not happen. The order
  may exist. It is marked `AMBIGUOUS`, trading pauses (safety gate: unresolved orders) and it is resolved by looking the
  client order id up on the exchange (`/api/orders/status` for the backend route, a signed lookup for the direct route).
  It is never resubmitted.

## Server-side portfolio risk

Before a backend Live order is submitted, the server fetches the exchange account's current open USDT-perpetual positions using its authenticated venue credentials. It enforces a per-order notional ceiling, maximum open-position count, total account notional and per-symbol notional. If the exchange position query fails or any open position has unknown notional, the backend refuses the order rather than assuming exposure is zero. The direct route continues to apply the local `SafetyGate` and exchange reconciliation.

Default server limits: `$250` per order notional, `5` open positions, `$1,000` total notional exposure and `$500` per-symbol notional exposure. They can be overridden with `MAX_ORDER_NOTIONAL_USD`, `MAX_OPEN_POSITIONS`, `MAX_TOTAL_EXPOSURE_USD` and `MAX_SYMBOL_EXPOSURE_USD`.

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

- **Process lifetime.** The monitor lives in the app process. It is not a foreground service, so when Android stops the process
  it stops too; on the next launch it probes immediately and the maintenance pass reconciles anything left open.
- **Two accounts.** The backend trades with server-side keys; the direct route uses the keys on the device. They may be different exchange accounts. Each order records its route (`backend` or `direct-<exchange>`) and reconciliation checks the matching account.
- **Realised PnL** of positions closed by TP/SL is not read back, so the daily-loss and loss-streak limits only see PnL recorded elsewhere in the app.
- **MT5** has no live execution: there is no bridge protocol in this repository and the router refuses MT5 live orders with a clear message. A proposed bridge contract (JSON over `wss`, `place`/`status`/`positions` with the client order id as idempotency key) is the next step and needs the bridge's real message format.
- Not yet exercised against live exchanges. Unit tests use fake HTTP and hand-written payloads only; run on testnet or with the minimum size before relying on it.

## Live trading is a supported mode

This router is the **live-order** path, not a paper-trading simulator. In LIVE mode it creates a durable ledger intent, runs the independent safety gate, and attempts the backend first. If the backend is demonstrably unavailable before the order reaches an exchange, it can use the saved direct Bitget or Bybit credentials. A user must still explicitly select LIVE mode, enable live trading in the app, and provide valid venue credentials. This implementation must never silently switch a DEMO session into LIVE.

The fallback boundary is deliberately strict: every unstructured HTTP 5xx, gateway timeout and any response that could mean an order reached the exchange are treated as AMBIGUOUS. Only explicit pre-submit infrastructure/configuration failures can trigger direct failover. The global Live kill switch and rate limits are authoritative and never fall back. The client order ID is reconciled; it is not submitted to a second route. A backend risk refusal or exchange rejection is authoritative and is not bypassed by direct execution.

### Live execution release gate

- [x] Backend-first live order route exists.
- [x] Signed direct Bitget and Bybit live route exists when device credentials are present and direct fallback is enabled.
- [x] Shared client order ID, durable ledger, duplicate guard, ambiguous-outcome suspension and reconciliation exist.
- [x] Independent risk gate is applied before live submissions.
- [ ] MT5 live route: not implemented. The MT5 vault fields alone do not constitute an executable bridge.
- [ ] MetaApi live route: not implemented.
- [ ] End-to-end testnet verification for Bitget and Bybit: not yet recorded.
- [ ] Production live trading approval: requires testnet verification, account-specific risk configuration and explicit user activation.

**Do not describe MT5 or MetaApi as live-capable until their authenticated place/status/positions/protection flows are implemented and tested.** Live trading must remain opt-in; this change does not enable or submit real orders.
