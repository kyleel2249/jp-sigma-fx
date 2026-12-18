# Forex-only universe

JP SIGMA FX lists, scans, trades, backtests and forward-tests **forex pairs only**. Crypto, metals (XAU, XAUT), indices and
every other non-forex product are not offered anywhere in the app or the backend.

## Instruments

| Route | What is listed |
|---|---|
| Bitget forex CFDs (UTA v3, `/api/v3/cfd/*`) | Every forex CFD in the account catalogue via `/api/market/forex-instruments`; only trading-enabled pairs take new orders |
| Bitget USDT forex perpetuals (`/api/v2/mix/*`) | `/api/market/instruments` and the ticker list return forex contracts only (`policy: forex_only`) |
| Spot FX (Twelve Data and provider chain) | Candles, daily market context and history for every selected pair, plus the always-tracked eleven |

The Bitget CFD trading API used here is the set of 16 v3 endpoints Bitget added on 10 September 2026, including the
`ask1`/`bid1` ticker fields (17 Sep 2026) and the instrument `currentTimezone` field (3 Nov 2026). The API key must have
UTA/CFD access and a CFD account must be open; Bitget error `40084` is reported as `bitget_cfd_uta_access_denied`.

## Enforcement points

* Backend: `_lib/forex-market.js` (listing), `_lib/trading-universe.js` (order selection), `_lib/forex-policy.js`
  (automated entries), `/api/orders/forex-cfd` (CFD catalogue checks), `strategy/dept-run.js` (runner signals).
  `/api/market/klines` and `/api/market/orderbook` refuse non-forex symbols with `forex_pairs_only`.
* App: `InstrumentRepository.all` and `MarketRepository.instruments` expose forex contracts only; `TradingUniverse` and
  `ForexPairStore` accept forex pairs only; `ForexAutoTradePolicy` guards device execution.
* Strategy Lab backtests and forward-tests the selected USDT forex perpetuals **and** the selected Bitget forex CFD pairs.
  Saved forward tests or results on non-forex symbols from older versions are dropped on start-up.

## Existing positions

This is an entry restriction, not a liquidation command. A position opened on a non-forex contract before this policy is
still priced (single-symbol ticker reads are allowed and flagged `exitPricingOnly`), managed and closable: contract rules
for every symbol are kept privately for sizing the close.

## Selection limits

Up to 50 USDT forex perpetuals per department (the server accepts 100 combined) and up to 200 CFD pairs, so "All Scalp"
and "All Day" select every forex pair Bitget lists.
