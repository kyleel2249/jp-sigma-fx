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

- **Process lifetime.** The monitor lives in the app process. It is not a foreground service, so when Android stops the process
  it stops too; on the next launch it probes immediately and the maintenance pass reconciles anything left open.
- **Two accounts.** The backend trades with server-side keys; the direct route uses the keys on the device. They may be different exchange accounts. Each order records its route (`backend` or `direct-<exchange>`) and reconciliation checks the matching account.
- **Realised PnL** of positions closed by TP/SL is not read back, so the daily-loss and loss-streak limits only see PnL recorded elsewhere in the app.
- **MT5** has no live execution: there is no bridge protocol in this repository and the router refuses MT5 live orders with a clear message. A proposed bridge contract (JSON over `wss`, `place`/`status`/`positions` with the client order id as idempotency key) is the next step and needs the bridge's real message format.
- Not yet exercised against live exchanges. Unit tests use fake HTTP and hand-written payloads only; run on testnet or with the minimum size before relying on it.


## Strategy-to-order qualification (added in the institutional intelligence branch)

The autonomous scan now requires a real broker candle history and the existing agent-cycle decision before it can construct an order. It additionally evaluates 5m, 15m and 1h candles using `InstitutionalCandleIntelligence`:
- 5m and 15m must produce the same non-neutral direction.
- Both fast timeframes must meet a score threshold (65 for Live, 55 for Demo).
- A directional 1h conflict vetoes the entry.
- A 1h high-volatility regime vetoes the entry.
- The agent-cycle side must agree with the independent candle direction.
- The independent risk guard and (for Live) SafetyGate/OrderLedger/execution router still run after this qualification.

The portfolio risk configuration also now enforces a persisted per-order notional ceiling (default 250 USDT) and rejects non-finite/non-positive capital or invalid leverage before execution. Existing total exposure, per-symbol exposure, open-position, daily-loss, loss-streak and protection checks remain.

## MT5 / MetaApi status

These adapters are not yet complete. The MT5 vault currently has login, password and a bridge URL, but the repository has no agreed bridge API contract or implementation. MetaApi needs an account ID and API/access token, plus account-region and symbol-specific volume/contract metadata. These are not currently represented by the vault or backend environment configuration. Until authenticated order submission, idempotent order lookup, open-position retrieval, exchange-side SL/TP verification and close/modify operations are implemented and tested, MT5/MetaApi must not be advertised as live-capable.


## Shared strategy and indicator library (bot-wide)

The shared `StrategyIndicatorLibrary` is now supplied to every `AgentsHub` strategy cycle through `CycleContext`, and is also evaluated by the autonomous scan-to-entry controller. The agent-authored/backtested DSL strategies remain active; the library is an independent confluence layer, not a replacement for the StrategyBook, OOS gates, sealed-data Breaker, analyst panel or risk guard.

Indicator snapshot currently includes:
- EMA 9/21/50 and SMA 20
- RSI 14 and MACD 12/26/9 histogram
- Bollinger upper band (20, 2 standard deviations)
- ATR 14 and VWAP
- Stochastic 14 and an explicitly labelled ADX proxy
- Volume SMA 20
- Donchian 20 upper/lower bounds
- CCI 20, OBV 20 and ROC 12

Strategy families and votes currently include:
- EMA trend-following and VWAP directional bias
- MACD/RSI momentum
- Bollinger/RSI mean reversion (eligible only in ranging regime)
- Donchian/volume breakout
- Smart-money FVG, liquidity sweep and BOS confluence
- AMD sweep/reclaim/distribution proxy
- Order-block/structure-break confirmation proxy
- ATR volatility guard

For automatic entries, the fast, intermediate and higher timeframe strategy results are checked for directional conflict and volatility. The live path still requires the agent-generated strategy to pass its in-sample, out-of-sample, sealed-data 2x-cost Breaker, analyst panel and risk checks. The shared library cannot send an order.


## Auction, ICT, Wyckoff and liquidity confluence

The shared library now also runs `AuctionMarketStrategyEngine` on each real OHLCV timeframe supplied to the bot:
- **Volume Profile:** estimated POC, 70% value area (VAH/VAL), nearest HVN and LVN.
- **POC behavior:** reclaim/rejection vote; POC is context, not a guaranteed support/resistance level.
- **ICT liquidity:** previous UTC day high/low sweep and reclaim/rejection. If the prior UTC day is not present in the fetched candles, a rolling 48-bar level is used and explicitly labelled as a fallback.
- **Wyckoff:** spring/upthrust proxy requiring range penetration, close back inside, wick proportion and relative-volume confirmation.
- **Auction context:** HVN/LVN location vote.

**Data-quality limitation:** the profile is a 48-bin typical-price allocation of candle volume. It is not exchange trade-print volume-at-price and must not be represented as a true tick-level footprint. Session highs/lows are not yet independently reconstructed for exchange-specific sessions; UTC prior-day and rolling levels are used. Missing/invalid candle history or zero volume fails closed.

These signals are added to the shared strategy consensus and therefore feed both the autonomous scan qualification and the AgentsHub strategy cycle. They do not place orders or bypass OOS/sealed-data tests, analyst vetoes, SafetyGate, order ledger, exchange protection or execution routing. Live remains available through the existing Bitget/Bybit execution path; no execution mode or live setting is changed by this strategy work.
