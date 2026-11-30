# MetaTrader 5 (MT5) execution

The app can place orders on a MetaTrader 5 account, including an MT5 **demo** account, in addition to its built-in simulated Demo account. The existing simulator, risk engine and Binance/Bitget testnet foundation are unchanged.

## How it connects

A Cloudflare Worker cannot speak the MT5 terminal protocol, so it talks to a bridge over HTTPS. The adapter targets the [MetaApi](https://metaapi.cloud) REST API (`/users/current/accounts/{id}/...`, header `auth-token`). Any self-hosted bridge exposing the same paths works if you set `MT5_API_BASE_URL`.

## Setup

1. Create a MetaApi account, add your MT5 account (a broker demo account is fine) and deploy it. Copy the API token and the account id.
2. Set Worker secrets (never in the app or repo): `MT5_API_TOKEN`, `MT5_ACCOUNT_ID`, plus the existing `LIVE_TRADING_UID` (your Firebase UID, owner-only).
3. Optional: `MT5_API_BASE_URL` (https only; default is MetaApi New York), `MT5_MARKET_DATA_BASE_URL` (candles are served from a different MetaApi host; default New York), `MT5_MAX_LOTS` (default `0.1`, max `100`), `MT5_MAX_SPREAD_BPS` (default `30`). If your MetaApi account is in another region, set both base URLs to that region's hosts.
4. Apply migration `0008_mt5_orders.sql` and deploy the Worker (`wrangler.jsonc` now uses `src/entry.ts`).

## Mobile app

Owner accounts see a **METATRADER 5** section on the Safety tab: connection and account summary, quote, an order ticket (review, then confirm), open positions with confirm-to-close, recent orders, and a banner to settle any order whose result is uncertain. Non-owner accounts see nothing.

## Endpoints (owner-only, Firebase bearer token)

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/mt5/status` | Connection, account summary, limits, unresolved orders |
| GET | `/v1/mt5/quote?symbol=EURUSD` | Bid/ask, spread, staleness |
| GET | `/v1/mt5/candles?symbol=EURUSD&interval=5m&limit=60` | Candles in the same shape as `/v1/market/candles` |
| GET | `/v1/mt5/positions` | Open positions |
| GET | `/v1/mt5/orders` | Order ledger (last 50) |
| POST | `/v1/mt5/orders` | `{clientOrderId, symbol, side, volume, stopLoss, takeProfit?}` market order |
| POST | `/v1/mt5/positions/{id}/close` | Close a position |
| POST | `/v1/mt5/orders/{id}/resolve` | Settle an `UNKNOWN` order after checking the terminal |

## Safety gates applied to every order

Owner allowlist; global trading enabled and no emergency stop; mandatory stop-loss on the correct side; broker volume min/max/step plus the app lot cap; quote no older than 15 s; spread cap; `max_open_positions` from the risk limits; risk-per-trade check; one order per `clientOrderId` (idempotent); orders with an uncertain result are recorded as `UNKNOWN`, never retried automatically, and block new orders until reconciled.

## Demo vs real money

The app does not decide this: orders execute on whichever MT5 account the bridge is connected to. Connect a demo account to trade demo money. The status call and the mobile panel show the broker server name so you can confirm what is connected.

## Known limitations (this release)

- Risk-per-trade is enforced exactly only when the symbol's profit currency equals the account currency (for example XAUUSD on a USD account). For other pairs the lot cap and spread/position limits apply, but currency conversion is not guessed.
- Market orders only.
- MT5 candles are available through the API, but the main chart, the agents and the order-flow analysis still use Binance/Bitget data (they are built around crypto USDT perpetual symbols and the `BINANCE|BITGET` venue type). Switching them to MT5 is a separate, larger change.
- MT5 secrets are Worker secrets only; they are not yet in the in-app key manager.
- Not typechecked or run in this environment, and MetaApi endpoint shapes were checked against its public documentation but not a live account. Run the checks below on a demo account first.

## First live check (demo account)

1. `GET /v1/mt5/status` -> `connected: true`, `executionEnabled: true`.
2. `GET /v1/mt5/quote?symbol=EURUSD` -> fresh quote (on a weekend it is correctly reported stale).
3. `GET /v1/mt5/candles?symbol=EURUSD&interval=5m` -> candles.
4. `POST /v1/mt5/orders` with `volume: 0.01` and a stop-loss; confirm the position in the MT5 terminal and `GET /v1/mt5/positions`.
5. `POST /v1/mt5/positions/{id}/close`.
