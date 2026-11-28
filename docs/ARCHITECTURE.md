# JP SIGMA FX architecture

## Trust boundaries
- Android is an untrusted presentation/control surface.
- Authentication and authorization are enforced server-side.
- Strategy and LLM outputs are proposals, never execution authority.
- A deterministic risk service must approve every order intent.
- Exchange credentials live only in Google Secret Manager.
- PostgreSQL is authoritative for orders, fills, positions, risk decisions and audit events. Firestore holds non-authoritative preferences and projections.

## Runtime topology
- Expo/React Native Android client.
- Cloud Run API, market-data gateway, strategy engine and execution workers.
- Pub/Sub for domain events; Cloud Tasks for bounded retries; Cloud Scheduler for maintenance.
- Cloud SQL PostgreSQL for transactional state.
- Firebase Authentication, App Check and FCM for identity, attestation and notifications.

## Safety invariants
1. Demo and Live use isolated credentials, queues, persistence and execution adapters.
2. Live trading is disabled by default and requires explicit server-side authorization.
3. Persist an idempotent order intent before sending it to a venue.
4. On ambiguous submission timeout, reconcile by client order ID before retrying.
5. Deactivation blocks new entries but must not abandon protective exits on existing positions.
6. Stale or unsynchronized market data blocks new entries.
7. Daily loss, drawdown, exposure and per-trade risk limits are enforced server-side.
8. Every risk decision and execution state transition is auditable.

## Current implementation boundary
This is a foundation scaffold. API health is implemented; readiness intentionally returns 503 until authentication and persistence are configured. There is no connected market feed, strategy runner, simulator, exchange adapter or order execution yet. Mobile switches are local UI previews and do not control a remote trading engine.
