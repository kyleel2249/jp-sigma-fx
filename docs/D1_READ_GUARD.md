# D1 read guard and automatic redeploy

## Why
Cloudflare D1's free tier stops every query once an account passes its daily row-read limit (5,000,000, error code 7500).
That also stops the deploy's own `wrangler d1 migrations apply`, so the backend could not deploy.

## What runs (all verified by `backend/test/d1-guard.test.js`)
- `functions/_lib/d1-guard.js` wraps `env.LEDGER_DB` in `functions/api/_middleware.js`. It never changes a result; if the
  guard itself fails, queries pass through.
- **Metering**: rows read / written / calls per table (migration `0017_d1_usage.sql`, table `d1_usage_daily`, flushed at most once a minute).
- **Cache**: 15 s read-through cache for `fx_candle_cache` and `fx_provider_holds`; any write to the table clears it.
- **Shedding**: at `D1_SHED_START_PCT` (85%) of `D1_DAILY_READ_BUDGET` (4,000,000), reads of research tables
  (candle observations, release vintages, daily history, provider stats, analysis snapshots) return HTTP 503
  `d1_read_budget` with `retryAt` and `Retry-After`. Orders, ledger, risk, watchdog and every table not listed are never shed. Writes are never shed.
- **Limit memory**: when D1 reports the daily limit, sheddable reads stop until 00:00 UTC instead of failing against D1.
- `loose index scan` in `/api/market/data-health` replaces `SELECT DISTINCT pair` over every stored candle.
- `GET /api/d1-usage` (signed in) shows the estimate, per-table detail and 7 days of history; `/api/health` carries `d1.level`.

Optional environment variables (defaults apply when unset, so nothing needs adding to `wrangler.toml`):
`D1_DAILY_READ_BUDGET` (`0` turns shedding off), `D1_SHED_START_PCT`, `D1_READ_CACHE_MS`, `D1_GUARD=false` (turns the guard off).

Limits: counts are per isolate merged through D1, so they are an estimate; `rows_read` is what D1 reports and D1 is the authority.

## Automatic redeploy after the reset
`.github/workflows/d1-reset-redeploy.yml` runs at 00:07, 00:37, 01:37 and 03:07 UTC. It looks at the newest CI run on `main`;
only if its `deploy-backend` job failed with the D1 daily-limit error does it re-run the failed jobs. Any other failure is left alone.
Scheduled workflows run only from the default branch, so this starts once the file is on `main`.
It does not cover the separate "Cloudflare Pages" check, which is Cloudflare's own git build.
