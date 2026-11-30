# MT5 broker integration

JP SIGMA FX now has two interchangeable MT5 connection providers behind one server-side adapter:

- **MetaApi Cloud** — uses the existing MetaApi-compatible execution adapter and MetaApi's separate market-data host for historical candles. The Worker never receives broker passwords.
- **Self-hosted Windows bridge** — services/mt5-bridge uses the official MetaTrader5 Python package against a locally installed MT5 desktop terminal. It implements the same narrow REST contract so the Worker and mobile app do not need a second trading implementation.

## Provider configuration

Configure Worker secrets (Cloudflare directly or GitHub Actions secrets, which the manual Cloudflare deployment workflow syncs):

| Secret | Purpose |
|---|---|
| MT5_PROVIDER | Default execution provider: METAAPI or SELF_HOSTED |
| MT5_API_TOKEN | MetaApi token |
| MT5_ACCOUNT_ID | MetaApi account ID |
| MT5_API_BASE_URL | Optional MetaApi regional trading REST base URL |
| MT5_MARKET_DATA_BASE_URL | Optional MetaApi regional market-data base URL |
| SELF_HOSTED_MT5_BASE_URL | HTTPS URL of the self-hosted bridge |
| SELF_HOSTED_MT5_TOKEN | Same long random token as MT5_BRIDGE_TOKEN on the bridge host |
| SELF_HOSTED_MT5_ACCOUNT_ID | MT5 login number configured on the bridge |
| MT5_MAX_LOTS | Existing per-order hard cap (default 0.10 lots) |
| MT5_MAX_SPREAD_BPS | Existing spread cap (default 30 bps) |

The legacy MT5_API_* secrets remain the MetaApi credentials. Adding self-hosted credentials does not overwrite or combine them. Set MT5_PROVIDER to choose which account receives execution requests. The Markets chart provider switch only changes the read-only chart/status source; it does not change the execution provider.

MetaApi's historical-candle REST endpoint is hosted separately from its trading REST endpoint. JP SIGMA FX uses the market-data host for historical bars and the account REST host for the currently forming candle. Regional hosts can be configured explicitly. See the [MetaApi historical candle API](https://metaapi.cloud/docs/client/restApi/api/retrieveMarketData/readHistoricalCandles/) and [current candle API](https://metaapi.cloud/docs/client/restApi/api/retrieveMarketData/readCandle/).

## Chart and market-data endpoints

All /v1/mt5/* endpoints retain Firebase ID-token authentication and the owner allowlist:

- GET /v1/mt5/status?provider=METAAPI|SELF_HOSTED
- GET /v1/mt5/symbols?provider=METAAPI|SELF_HOSTED
- GET /v1/mt5/quote?symbol=EURUSD&provider=METAAPI
- GET /v1/mt5/candles?symbol=EURUSD&timeframe=5m&limit=100&provider=METAAPI
- GET /v1/mt5/positions (default execution provider)
- Existing /v1/mt5/orders and position-close endpoints remain on the default execution provider.

The mobile Markets screen now has an Exchange feeds / MT5 broker switch. In MT5 mode, enter the broker's exact symbol (including suffixes such as .a or #) and choose MetaApi or Self-hosted. The existing candlestick renderer and indicators are reused. Broker candles are refreshed every two seconds through authenticated Worker requests; this is near-real-time polling, not a tick-by-tick WebSocket subscription. A disconnected or stale provider is surfaced as an error instead of silently substituting another provider's data.

The current chart timeframes exposed by the mobile chart are M1, M5, M15, H1 and H4. The server/bridge data adapter additionally accepts M30, D1, W1 and MN1 for future chart controls.

## Self-hosted bridge setup

Follow [the self-hosted bridge guide](../services/mt5-bridge/README.md). It must run on a Windows machine/VPS with MT5 installed and logged in to the target broker account. Expose it only through a private VPN or authenticated HTTPS reverse proxy. Do not publish port 8787 directly to the internet.

## Trading and safety boundary

- The selected MT5_PROVIDER determines where existing MT5 order and close requests execute. The chart provider selector does not change this.
- Both providers must use a dedicated demo account for initial validation. The bridge trades the account currently logged into its MT5 terminal.
- Existing server-side owner authorization, risk gates, lot/spread limits, idempotency and UNKNOWN order reconciliation remain in force.
- A timeout after submission is not proof of rejection. Reconcile in the broker terminal before retrying.
- This integration does not enable automatic real-money trading. Live execution must remain separately gated and be verified with broker demo data before any real account is selected.
