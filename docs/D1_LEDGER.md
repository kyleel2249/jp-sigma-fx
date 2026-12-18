> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Order ledger (Cloudflare D1)

An audit trail of every order request made through `POST /api/orders`. Ledger writes are best-effort and do not independently gate an order. If Cloudflare enforces the account-wide D1 daily row-read limit, D1-backed reads used for pair authorization, strategy eligibility, risk and position checks are unavailable; Live orders then fail closed rather than bypassing those checks.

| Item | Value |
|---|---|
| D1 database | `jp-sigma-fx-ledger` (`d7dd1a0e-5344-4ed9-afde-6652e9336305`) |
| Worker/Pages binding | `LEDGER_DB` (declared in `backend/wrangler.toml`) |
| Order schema | `backend/migrations/0001_order_ledger.sql` |
| Strategy idea audit | `backend/migrations/0015_strategy_idea_audit.sql` (`strategy_idea_audit`) |
| Usage aggregate | `backend/migrations/0018_d1_usage_totals.sql` (`d1_usage_totals`) |
| Writer | `backend/functions/api/_middleware.js` (intent before processing, outcome after) |
| Reader | `GET /api/ledger?limit=50&before=<id>`: the signed-in user's own orders, newest first |
| Health | `GET /api/health` -> `ledger`: `ready`, `not_bound`, `migration_missing`, `quota_exhausted` or `unreachable` |

Status values: `pending` (intent stored), `simulated` (demo/paper), `accepted` (exchange accepted a live order), `rejected` (4xx), `failed` (5xx). Retrying the same `clientOrderId` increments `attempts` on the existing row; another user can never overwrite or read it.

## Apply the schema
```bash
cd backend
npx wrangler login                      # or export CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID
npm run d1:migrate                      # remote
npm run d1:migrate:local                # local development
```
CI applies all pending remote migrations before each production deployment and verifies the order ledger, Forex strategy state/signal journal, usage tables (including `d1_usage_totals`) and strategy audit schema. A migration or verification failure fails the deployment; it is never downgraded to a warning. The `d1-reset-redeploy` workflow checks for a recognized D1 daily-quota failure and retries only the failed `deploy-backend` job after the quota reset.

## Verify
```bash
curl https://<domain>/api/health        # "ledger":"ready"
```
`migration_missing` means the binding works but the migration has not been applied.


## Runtime diagnostics

`GET /api/health` keeps the compact `ledger` status for older clients and adds
`ledgerDiagnostic` with a safe reason code. The possible states are:

- `ready` — the order-ledger schema can be read.
- `not_bound` — the Pages deployment has no `LEDGER_DB` binding.
- `migration_missing` — a required table or column is absent.
- `quota_exhausted` — Cloudflare D1 reports its daily row quota has been reached.
- `unreachable` — another D1 query failure occurred.

`forexStrategyState` and `forexStrategyDiagnostic` report the Forex signal journal's
`strategy_state` and `strategy_signals` schema. The older `goldStrategyState`
field remains as a compatibility alias; the stored strategy journal is still checked rather than bypassed.

The usage guard keeps one aggregate row per UTC day in `d1_usage_totals`, so each isolate refreshes the global estimate with a one-row read instead of repeatedly summing every per-table usage row. The default guard budget is 2,000,000 reads and research shedding starts at 70% of that budget, leaving a wide margin below the 5,000,000 free-tier ceiling. Research-only reads from candle observations, release vintages, provider statistics, backfill state, market-data schedules, strategy-idea audit, daily history and analysis snapshots are shed first; writes and essential order-governance tables are not shed while the account is below its hard limit.

When Cloudflare itself reports quota error 7500, the guard fails fast for all subsequent D1 reads until 00:00 UTC. This reflects the platform's account-wide enforcement: essential reads cannot be guaranteed at that point, so live orders fail closed.

These probes are read-only. They do not create orders or modify the take-profit/stop-loss policy. The order ledger
remains best-effort for order handling, while the deployment health gate requires the ledger and strategy schema
to be readable before publishing a verified production build. Raw SQL, database contents, and credentials are never
included in diagnostic responses.
