# Order ledger (Cloudflare D1)

An audit trail of every order request made through `POST /api/orders`. It is **best-effort and never gates trading**: if D1 is missing, unmigrated or down, orders behave exactly as before.

| Item | Value |
|---|---|
| D1 database | `jp-sigma-fx-ledger` (`d7dd1a0e-5344-4ed9-afde-6652e9336305`) |
| Worker/Pages binding | `LEDGER_DB` (declared in `backend/wrangler.toml`) |
| Order schema | `backend/migrations/0001_order_ledger.sql` |
| Strategy idea audit | `backend/migrations/0015_strategy_idea_audit.sql` (`strategy_idea_audit`) |
| Writer | `backend/functions/api/_middleware.js` (intent before processing, outcome after) |
| Reader | `GET /api/ledger?limit=50&before=<id>`: the signed-in user's own orders, newest first |
| Health | `GET /api/health` -> `ledger`: `ready`, `not_bound`, `migration_missing` or `unreachable` |

Status values: `pending` (intent stored), `simulated` (demo/paper), `accepted` (exchange accepted a live order), `rejected` (4xx), `failed` (5xx). Retrying the same `clientOrderId` increments `attempts` on the existing row; another user can never overwrite or read it.

## Apply the schema
```bash
cd backend
npx wrangler login                      # or export CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID
npm run d1:migrate                      # remote
npm run d1:migrate:local                # local development
```
CI applies all pending remote migrations before each production deployment and verifies that `strategy_idea_audit` exists. A migration or verification failure fails the deployment; it is never downgraded to a warning. The `d1-reset-redeploy` workflow checks for a recognized D1 daily-quota failure and retries only the failed `deploy-backend` job after the quota reset.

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

These probes are read-only. They do not create orders or modify the take-profit/stop-loss policy. The order ledger
remains best-effort for order handling, while the deployment health gate requires the ledger and strategy schema
to be readable before publishing a verified production build. Raw SQL, database contents, and credentials are never
included in diagnostic responses.
