> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Bitget CFD Forex integration

JP SIGMA FX treats Bitget CFD Forex instruments as a separate market family. CFD symbols are not USDT perpetual symbols and are never passed through the crypto futures order adapter.

## Account prerequisites

1. Open and activate a Bitget CFD account in the Bitget app or website. The Open API cannot create a CFD account.
2. Enable UTA account read, UTA trade read, and UTA trade write permissions on the API key.
3. Keep the API key, secret and passphrase in GitHub Actions secrets / Cloudflare Pages secrets:
   - `BITGET_API_KEY`
   - `BITGET_SECRET_KEY`
   - `BITGET_API_PASSPHRASE`
   - `BITGET_BASE_URL` (normally `https://api.bitget.com`)
4. Confirm the CFD account trading mode. Bitget returns the exact executable symbol from its instrument catalogue:
   - Zero-fee / STP: `.s` suffix (e.g. `EURUSD.s`)
   - ECN: no suffix (e.g. `EURUSD`)
   - Pro: `.pro` suffix (e.g. `EURUSD.pro`)
   - Standard+: `.p` suffix (e.g. `EURUSD.p`)
   
   JP SIGMA FX preserves the exact suffix and case returned by Bitget. Market quotes/candles are joined by `symbolCategory` when Bitget returns a mode-independent base symbol.
5. The existing CI deploy job checks the CFD instrument catalogue, ticker, account funds and current positions before deploying the Live route. It does not place a test order.

## Market endpoints

- `GET /api/market/forex-instruments`: enabled Bitget CFD FX catalogue, contract and lot rules.
- `GET /api/market/forex-tickers`: bid, ask, midpoint, spread and quote time.
- `GET /api/market/forex-candles?pair=EURUSD.s&interval=1m&limit=300`: closed candles. Bitget's 1m feed is aggregated to 5m for the Day strategy because the CFD API does not offer a native 5m interval.
- `POST /api/settings/forex-pairs`: authenticated Scalp/Day selections, persisted in D1.
- `POST /api/orders/forex-cfd`: authenticated, strategy-evidence-gated Live CFD execution (Demo requests are refused).

Only instruments with Bitget `enable=2` (trading enabled) are selectable. `enable=1` (close-only) and `enable=0` (disabled) are excluded.

## Strategy routing

- **Scalp:** H1 EMA20/EMA50 directional bias plus M1 EMA9/EMA21 alignment, recent pullback rejection and RSI confirmation. This is candle-based; no crypto order-book or trade-print data is fabricated for CFDs.
- **Day:** the existing five-agent H4/H1/M5 breakout/retest council and London/New York session controls.
- Each strategy has its own persisted pair selection and server-side entitlement check.
- Both require fresh closed candles and the server-side economic-calendar veto.
- The Android ExecutionRepository applies the existing account-mode, ExchangePolicy, AgentControls, Governance/Critic and DecisionAudit/Audit checks before calling the dedicated CFD route. CFD ballots use structure, liquidity and momentum evidence plus mandatory server-side execution/risk gates; unavailable crypto order-book/tape evidence is not fabricated.

## Live order controls

The CFD order route independently checks:
- Existing global Live mode, server Live enablement and the user's Live UID allowlist.
- CFD account status, current positions, margin level, free margin and account leverage.
- Exact current instrument symbol, enabled status, quote age, spread, price precision, lot minimum/maximum/step, tick size/value, stop level and contract size.
- Risk budget capped at 1% of allocated capital, TP/SL directional correctness, minimum 1.5R target, maximum 20% of free margin, per-order notional, per-symbol exposure, portfolio exposure and open-position count.
- Exchange-attached take-profit and stop-loss on every Live order.
- A single-attempt order POST. A network timeout is recorded as ambiguous and is never automatically replayed.
- Pre-order intent and post-order response in the existing D1 order ledger, including the full lot/contract/TP/SL/strategy payload and exchange request/order reconciliation details.

Default caps can be overridden with Cloudflare Pages variables:
- `FX_CFD_RISK_PERCENT` (default 1; hard-capped at 1)
- `FX_CFD_MAX_SPREAD_BPS` (default 50)
- `FX_CFD_MAX_OPEN_POSITIONS` (default 6)
- `FX_CFD_MAX_TOTAL_EXPOSURE_USD` (default 2500)
- `FX_CFD_MAX_SYMBOL_EXPOSURE_USD` (default 750)
- `FX_CFD_MAX_ORDER_NOTIONAL_USD` (default 1000)

The route does not enable Live mode or change the existing UID allowlist. A CFD order is only eligible when the existing server Live controls authorize it and Bitget accepts the CFD trade permission.

## Demo reconciliation

Demo CFDs preserve the Bitget lot quantity, contract size and quote-to-USD conversion in the simulated position record. CFD stops are enforced even when the legacy global crypto stop-loss switch is off. Demo CFD positions preserve their lot quantity, contract size and quote-to-USD conversion. The shared Demo mark helper supports Bitget CFD ticker reconciliation and contract-aware PnL, fees and overnight carry assumptions; the Live route independently attaches exchange-side TP/SL.


## Deployment troubleshooting: Bitget error 40084

If the deployment preflight returns `bitget_cfd_requires_uta_account` / Bitget code `40084`, the configured API key is associated with a Classic account. Bitget CFD Open API requires a Unified Trading Account (UTA) key. Upgrade the Bitget account to UTA using Bitget's [UTA upgrade guide](https://www.bitget.com/docs/classic/uta-api-upgrade-guide) or the app's Assets → Upgrade to Unified Trading Account flow. Bitget documents that existing API keys automatically gain UTA access after the upgrade. Then verify UTA account-read and trade-read permissions on the API key; create and replace the three GitHub Actions secrets `BITGET_API_KEY`, `BITGET_SECRET_KEY` and `BITGET_API_PASSPHRASE` only if the existing key still lacks the required UTA access. Keep withdrawal permission disabled. Rerun the main deployment workflow; do not bypass the CFD readiness check.
