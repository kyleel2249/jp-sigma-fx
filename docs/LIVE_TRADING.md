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
