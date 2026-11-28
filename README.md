# JP SIGMA FX

Standalone Android-first, demo-first AI-assisted scalping platform.

## Current implementation status

The repository now contains:
- Expo / React Native Android app with Firebase email/password sign-in and persistent auth storage.
- Authenticated Fastify API that verifies Firebase ID tokens and checks revocation.
- PostgreSQL schema for users, account state, global/strategy controls, risk limits, market ticks, orders, positions, ledger entries and audit events.
- Deterministic risk engine with unit tests.
- Demo execution with idempotency keys, simulated spread/slippage/fees, stop-loss/take-profit, position close and persistent accounting.
- Twelve Data read-only WebSocket market-data worker with tick persistence and reconnect handling.
- Four deterministic starter agents: trend, momentum, volatility and scalping.
- Scheduled Cloud Run agent job definition, global deactivation and latched emergency stop.
- GitHub Actions type-check and unit-test workflow.

**Important:** source implementation is not the same as a deployed operational service. Firebase Authentication, Cloud SQL, Secret Manager, Cloud Run, Twelve Data credentials and Cloud Scheduler still require project configuration and deployment. No APK has been built. Live exchange execution is not implemented or enabled.

## Stack
- React Native + Expo + TypeScript (Android package: `com.jpsigmafx.app`)
- Fastify API on Node.js 22
- Firebase project identifier: `jp-sigma-fx`
- PostgreSQL / Cloud SQL for authoritative financial state
- Cloud Run API, market-data service and scheduled agent job
- Twelve Data read-only streaming prices

## Local development
Requirements: Node.js 22, npm 10+, Android Studio/Android SDK.

```bash
npm install
cp .env.example apps/mobile/.env
# Fill in Firebase public config and API URL in apps/mobile/.env
npm run dev:mobile
```

For Android emulator API access, use `http://10.0.2.2:8080` as the API URL. For a physical device, use a reachable HTTPS or LAN URL.

API development:

```bash
cp services/api/.env.example services/api/.env
npm run dev:api
```

Run checks:

```bash
npm run typecheck
npm test
```

Apply database schema after PostgreSQL is provisioned:

```bash
npm run build
npm run migrate
```

## Configuration
- Enable Email/Password in Firebase Authentication and provide the public Firebase app config to the Android build.
- Configure Cloud Run Application Default Credentials and PostgreSQL DATABASE_URL.
- Store DATABASE_URL and TWELVEDATA_API_KEY in Google Secret Manager.
- Configure MARKET_SYMBOLS only for symbols enabled by the Twelve Data subscription.
- Deploy the API, single-instance market-data service and scheduled agent job using manifests under infra/gcp/.

See [Firebase setup](docs/FIREBASE_SETUP.md), [backend operations](docs/BACKEND_OPERATIONS.md), [architecture](docs/ARCHITECTURE.md) and [release gates](docs/RELEASE_GATES.md).

## Safety and limitations
- Demo is the only execution mode.
- Live market data is read-only; the API has no exchange order adapter.
- Every Demo entry passes deterministic server-side risk checks and rejects stale prices.
- Global deactivation blocks new entries and disables implemented strategies while protective position management continues.
- Emergency stop latches and requires a platform-admin claim to clear; clearing never reactivates trading.
- Four starter agents are implemented. SMC, FVG, order-flow, VWAP and reversal agents remain unavailable until their data and strategies are implemented.
- Demo fills currently model spread, slippage and fees; full partial fills, funding, latency distributions and exchange-specific execution behavior remain future work.
