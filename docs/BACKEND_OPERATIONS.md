# Backend operations

## PostgreSQL
Create a PostgreSQL database in a supported Google Cloud region. Store the connection string in Secret Manager as `jp-sigma-database-url`. Configure Cloud Run Cloud SQL attachment and use a private connection or Cloud SQL connector. Apply schema before enabling API traffic:

```bash
npm install
npm run migrate
```

The schema contains Firebase UID ownership, Demo account state, risk limits, global/strategy controls, market ticks, orders, positions, double-entry-style ledger events and audit events. The ledger is authoritative; never accept balance or PnL values supplied by the app.

## API
Deploy `infra/gcp/cloudrun-api.yaml` after replacing project, region, image, Cloud SQL instance and service-account placeholders. Attach the API service to the Cloud SQL instance and grant its runtime identity access to the database secret. The Android client cannot mint Cloud Run IAM identity tokens, so make the API service invokable at the Cloud Run IAM layer; every application route other than health/readiness still requires a valid Firebase ID token and is authorized against that token's UID. `/ready` stays 503 until PostgreSQL is reachable and migrations have been applied.

## Live market data
The Twelve Data adapter uses its read-only WebSocket quote stream and persists ticks to PostgreSQL. Create Secret Manager secret `jp-sigma-twelvedata-key` and set the enabled symbols in `MARKET_SYMBOLS`. Deploy `infra/gcp/cloudrun-market-data.yaml` as a dedicated single-instance service to avoid duplicate provider connections from API autoscaling. Verify provider subscription entitlements and symbol formats before choosing the symbol list.

The API reports the latest persisted ticks and their age. The Demo order service rejects stale ticks. The provider key must never be included in Expo variables, GitHub source, or the APK.

## Scheduled agents and protective position management
Build the API image and create a Cloud Run Job using command `node`, argument `dist/agents/worker.js`. Schedule the Cloud Run Jobs `run` API with Cloud Scheduler every minute using an OAuth service account restricted to that job. The worker uses a PostgreSQL advisory lock, checks Demo stop-loss/take-profit levels even when new entries are disabled, then evaluates enabled Demo strategies.

Global deactivation blocks new entries and disables strategy toggles. It deliberately does not cancel protective management for open positions. Emergency stop also blocks new entries and disables all strategies; clearing it requires a platform administrator claim and never automatically reactivates trading. A trusted operator can assign the claim from an authorized environment using `ADMIN_UID=... CONFIRM_PLATFORM_ADMIN=YES FIREBASE_PROJECT_ID=jp-sigma-fx npm --workspace @jpsigma/api run grant-platform-admin` with Application Default Credentials. Never expose this command through a public API.

## Current limits
- Only Demo order execution is implemented.
- The live market-data adapter is read-only.
- Trend, momentum, volatility and scalping are deterministic starter strategies, not independently validated profitable strategies.
- Other listed strategy families are marked unimplemented and cannot be activated individually.
- Demo simulator uses synthetic spread, slippage and fees. It is not an exchange fill emulator with full partial-fill, latency and funding models.
- No Live venue adapter or Live order path exists.
