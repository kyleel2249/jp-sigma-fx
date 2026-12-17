# Deployment

## 1. Firebase (Auth + Firestore)
1. Create a Firebase project; enable **Authentication → Sign-in method → Anonymous** (the app opens an anonymous account on launch, see the last section) and, if you want email sign-in, **Email/Password**.
2. Add an Android app with package `com.scalper.bot`; download `google-services.json` to `app/google-services.json` (CI reads the Firebase project for both the APK and the backend from this file). Without it the app still builds, but sign-in is disabled and Live orders cannot be sent.
3. The project id in that file must equal the backend `FIREBASE_PROJECT_ID`; otherwise the backend rejects the app's ID tokens (`bad_audience`).
4. Create Firestore, then deploy rules: `firebase deploy --only firestore` (rules in `firebase/`).
5. Run rules tests locally with `cd firebase/rules-test && npm install && npm test` (needs Java 21+). The active CI workflow runs the same emulator suite in its `firestore-rules` job.

## 2. Cloudflare Pages (API)
The `deploy-backend` CI job is manual: GitHub > Actions > CI > Run workflow on `main`. It deploys after backend tests and Firestore rules tests pass; pushes and tags never deploy. Manual setup:
1. Pages project `jp-bots`, root directory `backend`, build command empty, output directory `public`.
2. Variables live in `backend/wrangler.toml` (CI rewrites them from GitHub repository variables). Secrets are uploaded with `wrangler pages secret put NAME`.
3. Verify: `curl https://<domain>/api/health` (reports `tradingMode`, `authConfigured` and `ledger`). CI performs this check after every deploy it runs using `BACKEND_BASE_URL` or the default `https://jp-bots.pages.dev`.
4. `BACKEND_BASE_URL` must be the **deployed API origin** (normally `https://jp-bots.pages.dev`, or your custom domain), never the GitHub repository URL: the Android app and the CI health check call `<BACKEND_BASE_URL>/api/...`, which GitHub does not serve.

### How GitHub is connected to Cloudflare
The `jp-bots` project is a **Pages (Direct Upload) project** deployed by GitHub Actions: a manual run of the CI workflow on `main` runs `deploy-backend`, which runs `wrangler pages deploy` with the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. That workflow is the GitHub-to-Cloudflare link. (Cloudflare does not convert a Direct Upload project into a dashboard Git-integration project; if you want that instead, create a new Pages project with *Connect to Git* and move the domain over.)

**Turn off Cloudflare's own auto build.** If commits show a "Cloudflare Pages" check, the project is also connected to Git and Cloudflare builds on each push, independently of this repository. In the Cloudflare dashboard: Workers & Pages > `jp-bots` > Settings > Builds > Branch control: turn off automatic production branch deployments and set Preview branch to None.

The token needs **Account > Cloudflare Pages > Edit** and **Account > D1 > Edit**. The workflow now fails visibly if the token cannot access the account or Pages project; it no longer reports a skipped deployment as a successful deploy. It applies D1 migrations and verifies `/api/health` after deployment.

### Order ledger (Cloudflare D1)
See `docs/D1_LEDGER.md`. Binding `LEDGER_DB` -> database `jp-sigma-fx-ledger`; schema in `backend/migrations`; CI applies it before each deploy.

## 3. Live-trading gate
A Live order is placed only when **all** of these are true; anything else is simulated or rejected:
1. The client explicitly sends `requestedMode: "live"` (a request without a mode is treated as paper, never Live).
2. `TRADING_MODE=live` **and** `LIVE_TRADING_ENABLED=true`.
3. The caller is signed in with a valid Firebase ID token for `FIREBASE_PROJECT_ID`.
4. The order passes server risk limits (`MAX_CAPITAL_USD`, `MAX_LEVERAGE`, `MAX_SL_PERCENT`, `MAX_ORDER_NOTIONAL_USD`, `MAX_OPEN_POSITIONS`, `MAX_TOTAL_EXPOSURE_USD`, `MAX_SYMBOL_EXPOSURE_USD`, reward-to-risk and weekend guard), and a fresh signed exchange-position query confirms current portfolio exposure is within limits.
5. The exchange contract rules (quantity step, tick size, minimums and leverage cap) accept the order.

**Who may place server Live orders:** by the owner's decision the deploy adds `*` to `LIVE_TRADING_UIDS`, so **any signed-in Firebase account can place Live orders with the server-held exchange keys**, within the server's risk limits. List the owner's UID (Firebase console → Authentication → Users) in the repository secret or variable `LIVE_TRADING_UIDS` to keep owner-only actions. Listed UIDs are masked in workflow logs, and duplicate or malformed entries are discarded.

Use exchange keys with **position/account read + futures trade permission, no withdrawals**, and an IP allow-list where supported. The backend must read open positions before a Live order; keys without read permission will be refused.

## 4. GitHub Actions configuration
| Kind | Names |
|---|---|
| Secrets | `CLOUDFLARE_API_TOKEN` (Account → Cloudflare Pages → Edit and Account → D1 → Edit), `BITGET_API_KEY`, `BITGET_SECRET_KEY`, `BITGET_API_PASSPHRASE`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `FIREBASE_ANDROID_GOOGLE_SERVICES_JSON` |
| Variables | `CLOUDFLARE_ACCOUNT_ID`, `BACKEND_BASE_URL`, `FIREBASE_PROJECT_ID`, `TRADING_MODE`, `LIVE_TRADING_ENABLED`, `LIVE_TRADING_UIDS` (owner UIDs; the deploy adds `*`), `BITGET_EGRESS_REGIONS` (optional, see BITGET_CONNECTIVITY.md), `MAX_CAPITAL_USD`, `MAX_LEVERAGE`, `MAX_SL_PERCENT` |

## 5. Android
The app defaults `BACKEND_BASE_URL` to `https://jp-bots.pages.dev` (the `jp-bots` Pages project that CI deploys). A blank `BACKEND_BASE_URL` repository variable no longer produces a backend-less build. `https://*.workers.dev` hosts are not produced by anything in this repository (it deploys Pages Functions, not a Worker script), so do not point the app at one unless you have separately deployed an API that serves the same `/api/*` routes.
`./gradlew assembleDebug -PBACKEND_BASE_URL=https://<domain>`. CI builds debug and release APKs on every run. A release is published for the in-app **Update App** button only when all four signing secrets are valid; otherwise the APK is signed with a throw-away key and is not published, because it could not update an installed app.

## Known limitations
- Live execution exists for Bitget only and is tested against mocked exchange responses, not a real exchange.
- Rate limiting is best-effort per isolate; bind Cloudflare rate-limiting rules or a Durable Object for hard limits.
- Exchange response normalisers are tested against hand-written fixtures, not live responses.
- `backend/package-lock.json` is committed; use `npm ci` for reproducible installs.

## Always-open account (anonymous sign-in)

The app opens a Firebase **anonymous** account on launch when nobody is signed in (`AuthRepository.ensureSignedIn`), and reopens one after any sign-out. Firebase keeps the session across restarts, so the app can always obtain an ID token. An existing email session is never replaced.

- Required one-time step: Firebase console > Authentication > Sign-in method > enable **Anonymous**. Until then the app stays signed out and the backend answers 401.
- The account strip under the backend status, visible on every tab, shows the live state: signed in anonymously (with a short user id), signing in, or the exact reason sign-in is failing. Failed attempts retry automatically with a growing delay (5 s up to 60 s), or immediately with **Retry**.
- With `LIVE_TRADING_UIDS=*` (owner decision, see `ASSESSMENT.md`), every such account can place Live orders through the server-held Bitget keys. Anyone holding the APK or the Firebase web API key can create one. Limits that still apply: per-user and per-IP rate limits, symbol allow-list, risk limits, weekend and session rules.
- To restrict later: replace `*` in `LIVE_TRADING_UIDS` with explicit UIDs.
