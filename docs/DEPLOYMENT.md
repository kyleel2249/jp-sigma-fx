# Deployment

## 1. Firebase (Auth + Firestore)
1. Create a Firebase project; enable **Authentication → Email/Password**.
2. Add an Android app with package `com.scalper.bot`; download `google-services.json` to `app/google-services.json` (git-ignored). Without it the app still builds, but sign-in is disabled and Live orders cannot be sent.
3. The project id in that file must equal the backend `FIREBASE_PROJECT_ID`; otherwise the backend rejects the app's ID tokens (`bad_audience`).
4. Create Firestore, then deploy rules: `firebase deploy --only firestore` (rules in `firebase/`).
5. Rules are covered by emulator tests: `npm run test:rules` (needs Java 11+; runs automatically in the `firestore-rules` CI job).

## 2. Cloudflare Pages (API)
The `deploy-backend` CI job deploys from `main` after the backend tests pass. Manual setup:
1. Pages project `jp-bots`, root directory `backend`, build command empty, output directory `public`.
2. Variables live in `backend/wrangler.toml` (CI rewrites them from GitHub repository variables). Secrets are uploaded with `wrangler pages secret put NAME`.
3. Verify: `curl https://<domain>/api/health` (reports `tradingMode`, `authConfigured` and `ledger`). When the `BACKEND_BASE_URL` repository variable is set, CI performs this check after every deploy.
4. `BACKEND_BASE_URL` must be the **deployed API origin** (normally `https://jp-bots.pages.dev`, or your custom domain), never the GitHub repository URL: the Android app and the CI health check call `<BACKEND_BASE_URL>/api/...`, which GitHub does not serve.

### How GitHub is connected to Cloudflare
The `jp-bots` project is a **Pages (Direct Upload) project** deployed by GitHub Actions: every push to `main` runs `deploy-backend`, which runs `wrangler pages deploy` with the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. That workflow is the GitHub-to-Cloudflare link. (Cloudflare does not convert a Direct Upload project into a dashboard Git-integration project; if you want that instead, create a new Pages project with *Connect to Git* and move the domain over.)

The token needs **Account > Cloudflare Pages > Edit** and **Account > D1 > Edit**. If it lacks Pages access, the workflow prints a warning and skips the deploy while the job still shows green, so read the job log after the first run.

### Order ledger (Cloudflare D1)
See `docs/D1_LEDGER.md`. Binding `LEDGER_DB` -> database `jp-sigma-fx-ledger`; schema in `backend/migrations`; CI applies it before each deploy.

## 3. Live-trading gate
A Live order is placed only when **all** of these are true; anything else is simulated or rejected:
1. The client explicitly sends `requestedMode: "live"` (a request without a mode is treated as paper, never Live).
2. `TRADING_MODE=live` **and** `LIVE_TRADING_ENABLED=true`.
3. The caller is signed in with a valid Firebase ID token for `FIREBASE_PROJECT_ID`.
4. The order passes the server risk limits (`MAX_CAPITAL_USD`, `MAX_LEVERAGE`, `MAX_SL_PERCENT`, reward-to-risk, weekend guard) and the exchange contract rules (quantity step, tick size, minimums, leverage cap).

**Who may place Live orders:** by default (`LIVE_TRADING_UIDS` empty or `*`) **any signed-in user**, and every such order is placed with the exchange API keys held by the backend. To restrict Live trading, set `LIVE_TRADING_UIDS` to a comma-separated list of Firebase UIDs (Firebase console → Authentication → Users); everyone else then gets `live_not_authorized_for_user`. Keep new-account registration under control (or add the restriction) if the exchange account should not be reachable by arbitrary users.

Use exchange keys with **trade-only permission, no withdrawals**, and an IP allow-list where supported. Bybit also needs an explicit `BYBIT_BASE_URL` (`https://api-testnet.bybit.com` or `https://api.bybit.com`).

## 4. GitHub Actions configuration
| Kind | Names |
|---|---|
| Secrets | `CLOUDFLARE_API_TOKEN` (Account → Cloudflare Pages → Edit and Account → D1 → Edit), `BYBIT_API_KEY`, `BYBIT_API_SECRET`, `BITGET_API_KEY`, `BITGET_SECRET_KEY`, `BITGET_API_PASSPHRASE`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `FIREBASE_ANDROID_GOOGLE_SERVICES_JSON` |
| Variables | `CLOUDFLARE_ACCOUNT_ID`, `BACKEND_BASE_URL`, `FIREBASE_PROJECT_ID`, `TRADING_MODE`, `LIVE_TRADING_ENABLED`, `LIVE_TRADING_UIDS` (optional), `BYBIT_BASE_URL`, `MAX_CAPITAL_USD`, `MAX_LEVERAGE`, `MAX_SL_PERCENT` |

## 5. Android
The app defaults `BACKEND_BASE_URL` to `https://jp-bots.pages.dev` (the `jp-bots` Pages project that CI deploys). A blank `BACKEND_BASE_URL` repository variable no longer produces a backend-less build. `https://*.workers.dev` hosts are not produced by anything in this repository (it deploys Pages Functions, not a Worker script), so do not point the app at one unless you have separately deployed an API that serves the same `/api/*` routes.
`./gradlew assembleDebug -PBACKEND_BASE_URL=https://<domain>`. CI builds debug and release APKs on every run. A release is published for the in-app **Update App** button only when all four signing secrets are valid; otherwise the APK is signed with a throw-away key and is not published, because it could not update an installed app.

## Known limitations
- Live execution exists for Bybit and Bitget only and is tested against mocked exchange responses, not a real exchange. MT5 live execution is not implemented in this repository.
- Rate limiting is best-effort per isolate; bind Cloudflare rate-limiting rules or a Durable Object for hard limits.
- Exchange response normalisers are tested against hand-written fixtures, not live responses.
- `backend/` has no lockfile, so `npm install` resolves `wrangler` at deploy time; commit a `package-lock.json` (and use `npm ci`) for reproducible deploys.
