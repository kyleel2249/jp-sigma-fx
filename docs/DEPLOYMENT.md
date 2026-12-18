# Deployment

## 1. Cloudflare Pages (API)
The `deploy-backend` CI job is manual: GitHub > Actions > CI > Run workflow on `main`. It deploys after backend tests pass; pushes and tags never deploy. Manual setup:
1. Pages project `jp-bots`, root directory `backend`, build command empty, output directory `public`.
2. Variables live in `backend/wrangler.toml` (CI rewrites them from GitHub repository variables). Secrets are uploaded with `wrangler pages secret put NAME`.
3. Verify: `curl https://<domain>/api/health` (reports `tradingMode` and `ledger`). CI performs this check after every deploy it runs using `BACKEND_BASE_URL` or the default `https://jp-bots.pages.dev`.
4. `BACKEND_BASE_URL` must be the **deployed API origin** (normally `https://jp-bots.pages.dev`, or your custom domain), never the GitHub repository URL: the Android app and the CI health check call `<BACKEND_BASE_URL>/api/...`, which GitHub does not serve.

### How GitHub is connected to Cloudflare
The `jp-bots` project is a **Pages (Direct Upload) project** deployed by GitHub Actions: a manual run of the CI workflow on `main` runs `deploy-backend`, which runs `wrangler pages deploy` with the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. That workflow is the GitHub-to-Cloudflare link. (Cloudflare does not convert a Direct Upload project into a dashboard Git-integration project; if you want that instead, create a new Pages project with *Connect to Git* and move the domain over.)

**Turn off Cloudflare's own auto build.** If commits show a "Cloudflare Pages" check, the project is also connected to Git and Cloudflare builds on each push, independently of this repository. In the Cloudflare dashboard: Workers & Pages > `jp-bots` > Settings > Builds > Branch control: turn off automatic production branch deployments and set Preview branch to None.

The token needs **Account > Cloudflare Pages > Edit** and **Account > D1 > Edit**. The workflow now fails visibly if the token cannot access the account or Pages project; it no longer reports a skipped deployment as a successful deploy. It applies D1 migrations and verifies `/api/health` after deployment.

### Order ledger (Cloudflare D1)
See `docs/D1_LEDGER.md`. Binding `LEDGER_DB` -> database `jp-sigma-fx-ledger`; schema in `backend/migrations`; CI applies it before each deploy.

## 2. Live-trading gate
The backend supports **Live execution only**. It never simulates a successful order:
1. The client explicitly sends `requestedMode: "live"`. Missing, Demo or paper modes are rejected with `live_mode_required`.
2. `TRADING_MODE=live` **and** `LIVE_TRADING_ENABLED=true`.
3. The caller's UID must be authorized by `LIVE_TRADING_UIDS`. An empty allowlist authorizes nobody.
4. Bitget credentials must be valid and the account must be able to read its current state and submit the requested order.
5. Bitget's actual account and contract rules remain authoritative: account status, available margin, contract leverage, instrument status, minimum/maximum quantity, quantity step, price tick and minimum notional.
6. Any missing configuration, invalid request, unsupported mode, failed account query or exchange rejection fails closed. No paper fill, local synthetic position or simulated order success is returned.

**Who may place server Live orders:** by the owner's decision the deploy adds `*` to `LIVE_TRADING_UIDS`, so **any caller can place Live orders with the server-held exchange keys**, within the server's risk limits. List the owner's UID (the value of `DEFAULT_USER_ID`) in the repository secret or variable `LIVE_TRADING_UIDS` to keep owner-only actions. Listed UIDs are masked in workflow logs, and duplicate or malformed entries are discarded.

Use exchange keys with **position/account read + futures trade permission, no withdrawals**, and an IP allow-list where supported. The backend must read open positions before a Live order; keys without read permission will be refused.

## 3. GitHub Actions configuration
| Kind | Names |
|---|---|
| Secrets | `CLOUDFLARE_API_TOKEN` (Account → Cloudflare Pages → Edit and Account → D1 → Edit), `BITGET_API_KEY`, `BITGET_SECRET_KEY`, `BITGET_API_PASSPHRASE`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` |
| Variables | `CLOUDFLARE_ACCOUNT_ID`, `BACKEND_BASE_URL`, `TRADING_MODE`, `LIVE_TRADING_ENABLED`, `LIVE_TRADING_UIDS` (owner UIDs; the deploy adds `*`), `BITGET_EGRESS_REGIONS` (optional, see BITGET_CONNECTIVITY.md), `MAX_CAPITAL_USD`, `MAX_LEVERAGE`, `MAX_SL_PERCENT` |

## 4. Android
The app defaults `BACKEND_BASE_URL` to `https://jp-bots.pages.dev` (the `jp-bots` Pages project that CI deploys). A blank `BACKEND_BASE_URL` repository variable no longer produces a backend-less build. `https://*.workers.dev` hosts are not produced by anything in this repository (it deploys Pages Functions, not a Worker script), so do not point the app at one unless you have separately deployed an API that serves the same `/api/*` routes.
`./gradlew assembleDebug -PBACKEND_BASE_URL=https://<domain>`. CI builds debug and release APKs on every run. A release is published for the in-app **Update App** button only when all four signing secrets are valid; otherwise the APK is signed with a throw-away key and is not published, because it could not update an installed app.

## Known limitations
- Live execution exists for Bitget only and is tested against mocked exchange responses, not a real exchange.
- Rate limiting is best-effort per isolate; bind Cloudflare rate-limiting rules or a Durable Object for hard limits.
- Exchange response normalisers are tested against hand-written fixtures, not live responses.
- `backend/package-lock.json` is committed; use `npm ci` for reproducible installs.

## Open-access session

The app needs no sign-in. `AuthRepository` always holds one local session and the backend runs every request as `DEFAULT_USER_ID` (`operator`, set in `backend/wrangler.toml`; migration `0022_owner_uid_operator.sql` moved rows saved under the former owner id to it). Any `Authorization` header is ignored.

- With `LIVE_TRADING_UIDS=*` (owner decision, see `ASSESSMENT.md`), any caller who can reach the backend can place Live orders through the server-held Bitget keys. Limits that still apply: per-IP rate limits, symbol allow-list, risk limits, weekend and session rules.
- To restrict later: replace `*` in `LIVE_TRADING_UIDS` with explicit UIDs and put real authentication in front of `/api`.
- The desk's research and strategy state is backed up to the D1 table `desk_state` through `/api/desk-state` (migration `0021_desk_state.sql`).
