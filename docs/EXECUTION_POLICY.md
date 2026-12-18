> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Execution policy switches

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).

These Cloudflare variables control how live execution is gated. Code defaults are the strict values; `backend/wrangler.toml`
sets the permissive values below. Per-trade risk sizing and the exchange-attached structural stop-loss/take-profit are never
bypassed by any switch.

| Variable | Values | Effect |
|---|---|---|
| `GOLD_EXECUTION_OWNER` | unset (`app`) | Optional override, no longer deployed. `server` makes app orders on watched contracts get 409. |
| `STRATEGY_GOVERNANCE_MODE` | `enforce` / `self_approve` | `self_approve` skips the per-strategy D1 validation, approval and fingerprint lookups for automated live orders from allow-listed UIDs. Session windows, fresh evidence and UID allow-list still apply. |
| `PORTFOLIO_RISK_MODE` | `enforce` / `advisory` | `advisory` logs open-position/total/symbol exposure breaches (`order_portfolio_risk_advisory`) instead of blocking. Gold orders still require a verified position list so a second position on the same contract cannot be opened. |

Caps remain tunable: `MAX_CAPITAL_USD`, `MAX_LEVERAGE`, `MAX_SL_PERCENT`, `MAX_ORDER_NOTIONAL_USD`, `MAX_OPEN_POSITIONS`,
`MAX_TOTAL_EXPOSURE_USD`, `MAX_SYMBOL_EXPOSURE_USD`, `RISK_PER_TRADE_PERCENT` (max 2).

## What still has to be set for real orders

- `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, `LIVE_TRADING_UIDS`.
- Secrets: `BITGET_API_KEY`, `BITGET_SECRET_KEY`, `BITGET_API_PASSPHRASE`, and `DEPT_RUNNER_TOKEN` (32+ chars, also a GitHub secret; only for the weekend ranking publish and FX-history upload, not the scheduler).
- GitHub variable `GOLD_SCHEDULER_MODE=live` (the workflow defaults to `demo`).
- Bitget key: Futures read + trade, **no IP whitelist** (Cloudflare egress IPs rotate), withdrawals off.

## Cloudflare -> Bitget connectivity

All Bitget calls go through `bitgetFetch`: 8 s timeout, GET retries on network errors and 429/502/503/504, never any retry on
POST. Diagnose with `GET /api/health?probe=bitget` (rate-limited): reports public reachability, latency, clock skew and a signed
read-only check, with a classified cause (`api_key_ip_whitelist`, `signature_rejected`, `edge_blocked`, ...) and the fix.

## Bot and agent entry gate

Demo and Live bot or agent entries need a forex pair and an open FX market in any session (no
weekend, Christmas or New Year closure, or 16:45-17:15 New York rollover). The phone also limits how many open
positions may lean one way on a currency (default 2, set on the session card; CFD positions are not counted).
`GET /api/health` reports the server's window as `autoEntry`.
