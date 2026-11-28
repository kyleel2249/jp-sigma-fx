# Free-tier hosting migration plan

## Decision and constraints

JP SIGMA FX must run without enabling Google Cloud billing or attaching a payment method. Do not provision Cloud SQL, Cloud Run, Artifact Registry, Cloud Build, Pub/Sub, Cloud Tasks, or paid Google Cloud resources.

Keep Firebase Authentication on the Spark plan for email/password identity. The Android app continues to obtain Firebase ID tokens; privileged credentials must never be shipped in the APK.

## Existing implementation facts

The current backend is a Node.js 22 Fastify service. It uses `firebase-admin` with Application Default Credentials, the `pg` Pool API, PostgreSQL transactions/advisory locks, and a long-lived Twelve Data WebSocket worker. The Cloud Run YAML files describe paid/usage-billed infrastructure. These pieces are not directly deployable as Cloudflare Workers.

The financial engine must not be replaced by a thin demo mock. Preserve deterministic risk checks, idempotent order submission, transactional ledger updates, audit events, global controls, emergency stop, and protective position management.

## Target free-tier architecture (subject to account eligibility and current quotas)

- Firebase Authentication Spark: identity only.
- Cloudflare Workers: HTTP API and bounded scheduled agent execution.
- Cloudflare D1: transactional SQLite ledger and control state. The `jp-sigma-fx-ledger` database has been created on the user's Workers Free account; its ID is configured in `services/worker/wrangler.jsonc`.
- Cloudflare Cron Triggers: bounded agent cycles; no per-minute perpetual polling assumption until free-plan limits and workload are tested.
- Cloudflare Worker secrets: server-side Twelve Data key and Firebase verification configuration.
- Twelve Data Basic currently lists 8 API credits/minute and 800/day; its Basic usage is described as internal non-display. Treat it as an internal signal input only unless a separate license explicitly permits app display. Do not expose Basic-plan prices in the app, assume WebSocket access is perpetual, or claim continuous streaming. A five-minute polling design for two symbols would use about 576 symbol credits/day before retries/usage checks; it is not tick-level scalping data.
- Expo/React Native Android app remains the client.

## Mandatory migration work before deployment

1. Create a separate Worker-compatible API entrypoint (Fetch/Hono or native module); do not attempt to run Fastify's Node HTTP listener inside Workers.
2. Replace Firebase Admin SDK ADC verification with a Worker-compatible Firebase ID-token verifier. The initial Worker verifies RS256 signature, issuer, audience, expiry, issue time and subject using Google's cached signing keys. **Firebase token revocation and disabled-user status are not yet checked**; a server-side revocation/disabled-user policy is required before production release.
3. Port every PostgreSQL query to D1 prepared statements. Replace PostgreSQL-specific types, partial indexes, advisory locks, JSONB, BIGSERIAL, UUID handling, and transaction patterns with tested SQLite equivalents.
4. Preserve transactional invariants for order idempotency, balance/ledger/position writes, risk checks, and global controls. Use D1 batch/transaction semantics and concurrency tests; never emulate atomicity with separate unprotected writes.
5. Implement scheduled market-data polling with provider quota accounting, stale-data rejection, and bounded symbols. Ensure protective exits are not falsely reported as continuously monitored between cron runs.
6. Adapt mobile API configuration and response contracts only after Worker routes pass integration tests.
7. Add CI checks for Worker typecheck, unit tests, migration tests, API integration tests, and a no-secrets scan.
8. Deploy only after the user has connected Cloudflare and explicitly approved any external service account setup. Do not ask for Google Cloud billing.

## Safety and operational boundaries

- Demo-only execution remains mandatory; no exchange order adapter or live execution.
- No claims of 24/7 surveillance or uninterrupted execution on free tiers.
- No automatic creation of paid services.
- Do not remove the existing GCP implementation until the replacement passes parity tests. Keep GCP manifests clearly marked legacy/non-free.
- Never store provider keys in GitHub source, Expo public variables, app bundles, or chat messages.

## Current status

- Cloudflare Workers Free account confirmed; D1 database `jp-sigma-fx-ledger` created and its ID added to `services/worker/wrangler.jsonc`.
- Initial D1 schema committed at `services/worker/migrations/0001_initial.sql`; it has **not** been applied remotely.
- Worker now exposes health/readiness checks plus Firebase RS256 ID-token verification, per-user D1 account initialization, profile/controls reads, global and per-strategy switches, emergency-stop activation, and guarded emergency-stop clearing. Control transitions use D1 batch transactions.
- A D1-compatible deterministic risk module has been ported to BigInt/integer-scaled arithmetic with conservative rounding and 12 unit-test cases. The risk module was independently TypeScript-compiled and 12 matching assertions passed locally. Worker CI has been added to typecheck the full Worker and run the committed tests; a GitHub Actions result has not yet been observed.
- The Worker now includes an authenticated demo-order submission path with idempotency, stale-tick checks, integer-scaled risk validation, simulated spread/slippage/fees, optimistic account-state concurrency checks, and D1-batched order/position/ledger/audit writes. Read-only demo order/position and market snapshot routes are present. Idempotent demo position closing and settlement accounting are now implemented as well. Market-data ingestion, scheduled agents, Firebase revocation/disabled-user enforcement, and full end-to-end D1 integration tests remain outstanding; demo orders and closes cannot succeed until fresh ticks are ingested.
- No Worker has been deployed and no application traffic has been migrated. A repository commit is not a deployment or operational-readiness claim.
