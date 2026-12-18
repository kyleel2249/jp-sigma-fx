> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Evidence, discarded ideas and forward testing

Every discarded idea is classified from the filters that stopped it (`trading/Evidence.kt`):

- **NOT ENOUGH EVIDENCE**: only trade-count shortfalls. Never a permanent rejection, never a Live ban. Ledger stage `INCONCLUSIVE`.
- **FAILED**: a filter measured with enough trades and missed. Under the Strict policy it is kept out until released.

Each ledger entry stores the filter, measured value, required value and sample size (`HypothesisLedger.findings`); reports print them with
what it means and what happens next. `FilterDiagnostics` reports, per filter, blocks, sole-blocker count, near misses and filters that never act alone.
Nothing is loosened automatically.

Forward testing (manual only; automatic refresh and automatic winner enrollment are disabled): an under-sampled strategy with positive results and nothing measured against it
enters `PROBATION`: Demo only, 25% size, at most 12 at once, never Live. Passing ordinary-cost in-sample/out-of-sample gates ends probation.
The Strategy Lab also follows under-sampled, not-losing ideas in no-order forward tests.

Technical: order flow is read for the side being traded; no London/New York session at weekends; stale 15m candles are not fresh;
Live Forex CFD orders with a lost response are reconciled from Bitget order history (`/api/orders/forex-cfd-status`), never resent, and block a new
order on the same pair until settled; data-health reads a bounded window and a spent D1 allowance is a retryable 503, not a failed job.

Not verified here: Android Gradle build (CI), live endpoints, Bitget CFD history field names against a real account.
