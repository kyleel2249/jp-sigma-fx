# Free-tier hosting migration plan

## Decision and constraints

JP SIGMA FX must run without enabling Google Cloud billing or attaching a payment method. Do not provision Cloud SQL, Cloud Run, Artifact Registry, Cloud Build, Pub/Sub, Cloud Tasks, or paid Google Cloud resources.

Keep Firebase Authentication on the Spark plan for email/password identity. The Android app continues to obtain Firebase ID tokens; privileged credentials must never be shipped in the APK.

## Target free-tier architecture

- Firebase Authentication Spark: identity only.
- Cloudflare Workers: authenticated API and one-minute connection-recovery trigger.
- Cloudflare D1: financial ledger, controls, and bounded market-tick history.
- One SQLite-backed Cloudflare Durable Object: maintains public WebSocket connections to Binance USDⓈ-M Futures and Bitget USDT-M Futures.
- Android app remains the client. Exchange market prices are not exposed by the API until display licensing is confirmed.

## Perpetual futures watchlist

Only these contracts are permitted, on both venues:

- `XAUTUSDT`
- `BTCUSDT`
- `SOPHUSDT`

The exchange feeds are separate. Tick lookup, demo order simulation, and open-position uniqueness are scoped by both venue and symbol. Unsupported symbols and venues are rejected by the API.

## Market feed implementation

- Binance: combined USDⓈ-M Futures `@ticker` streams routed through `wss://fstream.binance.com/market/stream`.
- Bitget: public V2 WebSocket `ticker` channel for `USDT-FUTURES`.
- The Durable Object accepts only the three-symbol allowlist, validates positive decimal prices, validates bid/ask ordering and exchange event timestamps, and rejects data older than 15 seconds or more than 5 seconds in the future.
- To protect D1 free-tier write quotas, persisted snapshots are throttled to at most one per venue/symbol every 8 seconds. D1 stores only the latest row for each venue/symbol (six rows total), not a full tick-by-tick archive.
- A one-minute Cron Trigger asks the Durable Object to ensure both connections exist. WebSocket close/error events trigger bounded reconnect attempts.
- The market snapshot API reports freshness independently for all six venue/symbol combinations. Prices remain hidden.
- Demo order entry and close operations select the exact venue and symbol feed. Stale or missing data rejects the operation.
- All execution remains DEMO-only. No exchange order endpoints, API trading keys, or live orders are implemented.

## Free-tier resource guardrails

Cloudflare's published Workers Free limits currently include 100,000 requests/day and 10 ms CPU per Cron invocation. Durable Objects on Workers Free have 100,000 requests/day and 13,000 GB-seconds/day; D1 free quotas also cap daily writes. The persistent WebSocket design is intentionally a single Durable Object with two outbound exchange connections.

The feed's estimated usage is workload-dependent. Bitget's ticker channel can push on market changes as frequently as 200 ms; Binance ticker streams update about once per second. Durable Object WebSocket message billing is reduced by a 20:1 factor, but bursty markets can still approach the daily request allowance. The single always-connected Durable Object also consumes duration budget while active. D1 writes are throttled to a maximum theoretical 64,800 row writes/day (six venue/symbol streams, one write per eight seconds), before downtime or rejected messages. A unique venue/symbol key keeps the stored market snapshot table bounded to six latest rows.

These are estimates, not a guarantee that the feed will remain online indefinitely within the Free allowance. If Cloudflare rejects requests after a free quota is reached, the feed must fail closed and trading must remain disabled. Do not upgrade plans or enable billing to compensate.

## Mandatory remaining work before deployment

1. Run Worker typecheck, unit tests, and migration validation in CI.
2. Inspect the full PR diff and resolve any test or type failures.
3. Apply D1 migration `0002_exchange_market_feeds` only after explicit user approval.
4. Deploy the Worker and Durable Object only after explicit user approval; verify both exchange feeds and all six market snapshots before enabling demo trading.
5. Add a production-grade reconnect/uptime monitor and integration tests against mocked exchange frames.
6. Resolve Firebase token revocation and disabled-user enforcement before production release.
7. Do not remove the legacy Fastify/PostgreSQL service until parity testing is complete.

## Safety and operational boundaries

- Demo-only execution remains mandatory; no exchange order adapter or live execution.
- No claim of 24/7 surveillance, uninterrupted uptime, or guaranteed free-tier headroom.
- No automatic creation of paid services.
- Never store exchange credentials in source, app bundles, or chat. Public market-data streams do not require private trading keys.
- No Cloudflare D1 migration or Worker deployment has been performed by this PR.

## Current status

- Cloudflare Workers Free account confirmed; D1 database `jp-sigma-fx-ledger` created and its ID is configured.
- Initial D1 schema `0001` is committed but has not been applied remotely.
- This change adds the Binance and Bitget public market-feed coordinator, fixed three-contract allowlist, venue-specific tick selection, per-venue snapshot status, a one-minute connection recovery trigger, and D1 migration `0002` for venue-specific position uniqueness.
- The Durable Object and D1 migration are not active until their respective deployment/migration steps are explicitly approved and completed.
- Firebase revocation/disabled-user enforcement and full end-to-end D1 integration tests remain outstanding.
