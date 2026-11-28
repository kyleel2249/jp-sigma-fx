# JP SIGMA FX live-trading foundation

The application is being extended to support separate Demo and Live account modes. Demo execution remains independent and simulated. Live connectivity is a distinct exchange account integration.

## Current release boundary

This foundation provides server-side, read-only exchange account verification for Binance USDⓈ-M Futures and Bitget USDT-M Futures. It does **not** submit, amend, or cancel orders. Live order execution remains unavailable until the separate execution adapter, order reconciliation, protective-order handling, testnet verification, and release checks are complete.

## Worker secrets

Never put these values in the Android app, GitHub source, chat, or D1:

- `LIVE_TRADING_UID`: the Firebase UID authorized to use this single-owner exchange integration.
- `LIVE_EXCHANGE_ENVIRONMENT`: set to `TESTNET` for initial verification. Production is intentionally not the default.
- `BINANCE_FUTURES_API_KEY` and `BINANCE_FUTURES_API_SECRET`.
- `BITGET_FUTURES_API_KEY`, `BITGET_FUTURES_API_SECRET`, and `BITGET_FUTURES_PASSPHRASE`.

For initial connectivity checks, use testnet/demo credentials with read/account permission only. Never grant withdrawal permission. Keep the owner UID allowlist configured; without it, all live account routes fail closed.

## Endpoints

- `GET /v1/live/status`: returns configuration and verification state without revealing secrets or balances.
- `POST /v1/live/connect` with `{"venue":"BINANCE"}` or `{"venue":"BITGET"}`: verifies the exchange account read-only and records a successful check.
- `POST /v1/live/disconnect`: marks the app-side connection inactive; it does not revoke exchange keys.

Live account verification is not an authorization to trade. The future order path must require a separate, deliberate live activation and enforce risk limits server-side.


## Explicit testnet execution authorization gate

A separate owner-only endpoint can create a short-lived (30-minute) testnet execution authorization after all of these checks pass:

- The Firebase UID exactly matches `LIVE_TRADING_UID`.
- The Worker environment is `TESTNET`; production is rejected.
- The selected exchange has a successful testnet account verification record.
- The request includes the exact confirmation phrase `ENABLE TESTNET EXECUTION`.
- The Firebase session was freshly authenticated within the previous five minutes.

Endpoints:

- `POST /v1/live/authorize-testnet` with `{"venue":"BINANCE","confirmation":"ENABLE TESTNET EXECUTION"}` or Bitget.
- `POST /v1/live/revoke-testnet` with the selected venue.
- `GET /v1/live/status` reports whether the short-lived authorization remains valid.

This is only a safety gate for a future testnet order adapter. It does not place orders, enable production, or authorize real-money trading. No order endpoint is included in this stage. Revoke authorization when testing is complete.


## Testnet execution foundation (current development stage)

The next stage adds:

- A fail-closed execution gate requiring the owner allowlist, TESTNET environment, configured credentials, verified connection, unexpired and unrevoked per-exchange authorization, global activation, no emergency stop, and the app remaining in DEMO account mode.
- A preflight endpoint: `GET /v1/live/execution/readiness?venue=BINANCE&symbol=BTCUSDT` (or `BITGET`; supported symbols are XAUTUSDT, BTCUSDT, SOPHUSDT).
- A durable D1 intent schema with explicit states. An uncertain network result is intended to become `UNKNOWN` and must be reconciled before any retry; blind resubmission is prohibited.
- Read-only retrieval of Binance testnet `exchangeInfo` and Bitget USDT-futures contract configuration for the allowlisted symbols.
- Exact decimal validation of market-order quantity increments, minimum/maximum quantity, price ticks, and minimum notional. Binance market orders use the `MARKET_LOT_SIZE` filter when present; no floating-point rounding or guessed precision is used.
- Unit-tested HMAC helpers, exchange client-order ID sanitization, and contract-metadata parsing/precision validation.

**Important:** this stage is still foundation/preflight only. The readiness endpoint never places orders. Position-mode verification, the testnet order adapter, protective stop and take-profit confirmation, position/order reconciliation, and emergency-close behavior must still be implemented and tested before any testnet order endpoint is enabled. Production endpoints remain forbidden.


## Capital-protection and profitability graduation policy

Real-money execution is **not automatically enabled** by a profitable backtest, a single winning streak, or a testnet connection. Before any restricted live pilot can even be considered, the bot must pass every server-calculated qualification check using exchange-reconciled testnet records:

1. At least 30 calendar days of testnet execution and at least 100 closed trades.
2. Positive realized net profit after trading fees, funding, and measured slippage.
3. Profit factor of at least 1.25 (gross profits divided by absolute gross losses).
4. Maximum peak-to-trough equity drawdown no greater than 5%; worst daily loss no greater than 1%.
5. 100% of entries have exchange-confirmed protective stop coverage; zero unprotected open positions.
6. Zero unresolved/UNKNOWN execution intents, exact exchange-to-ledger reconciliation, and zero unresolved safety incidents in the previous seven days.

A pass only creates `ELIGIBLE_FOR_MANUAL_REVIEW`; it does not switch account mode or send a real-money order. The owner must separately review the evidence and explicitly approve a restricted live pilot. This prevents a temporary performance spike or stale/missing telemetry from activating real funds.

### Proposed restricted live pilot ceilings

If a separate live-execution release is approved, start with no more than 0.10% equity risk per trade, 0.50% daily loss, 2% account drawdown, one open position, and 1.0x gross notional exposure. Breaching a hard limit must block new entries and invoke the defined protective/emergency handling. These are hard ceilings, not targets, and may be tightened further. No leverage increase or automatic scale-up is permitted.

These checks reduce risk; they cannot guarantee capital preservation or future profits. Testnet results can differ from live fills, liquidity, funding, outages, and slippage. A live pilot requires independent monitoring and a user-controlled kill switch.


## Full perpetual-market discovery and sync

The market catalogue is sourced independently from each exchange's public contract metadata:
- Binance USDⓈ-M: active USDT-quoted, USDT-margined `PERPETUAL` contracts from `/fapi/v1/exchangeInfo`.
- Bitget: USDT-margined `perpetual` contracts from `/api/v2/mix/market/contracts?productType=USDT-FUTURES`.

The catalogue is stored in D1 and refreshed at least every six hours. Each venue has its own instrument status and exact contract quantity/price increments. Inactive or delisted symbols are excluded from the tradable selector.

Users can search both catalogues and maintain up to three selected venue/symbol pairs. The shared market-feed Durable Object subscribes only to selected symbols (maximum eight distinct symbols per venue across accounts); when no custom watchlist exists it retains the original BTCUSDT, SOPHUSDT and XAUTUSDT defaults. Quote persistence is throttled to 30 seconds per venue/symbol to protect the Cloudflare Workers Free D1 write allowance.

The market selector and demo order validation accept any currently active catalogue instrument. Testnet order readiness remains separately restricted to the three initially verified symbols until each additional contract is validated against the testnet venue metadata and execution safeguards. Production execution remains disabled.
