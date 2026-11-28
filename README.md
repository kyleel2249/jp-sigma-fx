# JP SIGMA FX

Standalone Android-first, demo-first AI-assisted scalping platform.

## Current status: foundation scaffold
Includes an Expo/React Native mobile shell, shared TypeScript contracts, a minimal Fastify API health service, initial Firebase security defaults, Cloud Run container definition and GitHub Actions type-check workflow.

**Not a live trading system yet.** Market data, authentication, durable ledger, strategy execution, exchange adapters and demo simulation are not connected. Mobile control switches are local previews only. Live trading is intentionally unavailable.

## Stack
- React Native + Expo + TypeScript (Android package: `com.jpsigmafx.app`)
- Fastify API on Node.js 22
- Firebase project identifier: `jp-sigma-fx`
- Google Cloud Run deployment target (not deployed)
- Firestore deny-all baseline rules

## Getting started
Requirements: Node.js 22, npm 10+, Android Studio/Android SDK for local Android builds.

```bash
npm install
cp .env.example apps/mobile/.env
npm run dev:mobile
```

Run API locally:

```bash
npm run dev:api
# GET http://localhost:8080/health
# GET http://localhost:8080/ready (503 until dependencies are configured)
```

## Security
Only public Firebase identifiers belong in Expo configuration. Never put exchange keys, service-account JSON, private keys or privileged tokens in the mobile app, Git history or `EXPO_PUBLIC_*` variables. Store server credentials in Google Secret Manager. Firestore rules intentionally deny all client reads/writes until reviewed owner-scoped policies are added.

## Implementation sequence
1. Identity, App Check and server authorization.
2. PostgreSQL schema and transactional financial ledger.
3. Market-data adapters with freshness, sequence and cross-venue checks.
4. Isolated realistic demo simulator.
5. Deterministic risk engine and strategy governance.
6. Idempotent execution, reconciliation and recovery.
7. Exchange sandbox adapters and independent safety verification.
8. Live mode only after all release gates pass.

See [architecture](docs/ARCHITECTURE.md) for trust boundaries and execution safeguards.
