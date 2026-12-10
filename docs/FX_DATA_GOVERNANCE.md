# FX data governance

## Durable observations
Migration 0016 adds provider-separated candle observations keyed by pair, timeframe, provider and candle-open timestamp. Successful validated live-feed responses are appended/upserted by provider; the latest-candle cache remains a fast path. Historical rows are never merged across providers, so a venue CFD and a spot reference remain distinct observations.

## Session-aware polling
`marketDataPriority()` marks London, New York and their overlap using IANA time zones (including daylight-saving changes). The recommended cadence is 15 seconds in the overlap, 30 seconds in either major session and 5 minutes otherwise. Economic calendars use a persisted 15-minute baseline. The scheduled refresh checks every 5 minutes and moves the next due time toward the actual publication timestamp, polling every 5 minutes inside the 30-minute release window; on-demand cache checks can refresh more frequently. Publication timestamps, not arbitrary high-frequency polling, drive the accelerated window.

## Economic vintages and backtests
Each observed event snapshot is stored with its source, scheduled release timestamp and observation timestamp. The first observed actual is the original value; later actual values are retained as later vintages. Query `GET /api/market/economic-vintages?asOf=<ISO timestamp>` to reconstruct only information available at a historical decision time. Backtests must use this endpoint's as-of value, never the latest revised value.

## Economic release scheduler
The `.github/workflows/fx-economic-release-scheduler.yml` workflow runs after successful main-branch CI and checks every five minutes on weekdays, calling the authenticated `POST /api/market/economic-refresh` endpoint. The `market_data_schedule` D1 row persists the last success and next due time, so cold Worker isolates do not cause repeated provider calls. The next due time is calculated from the nearest scheduled economic release. FRED initial-release and revision vintages are captured separately, with date-only availability conservatively set to end-of-day UTC to prevent intraday look-ahead.

## Historical backfill and retrieval
The `.github/workflows/fx-candle-backfill.yml` workflow runs after successful main-branch CI, then continues every six hours on weekdays; it can also be dispatched manually. It stops safely on provider quota exhaustion and resumes from persisted cursors. It checks each supported pair/timeframe, downloads up to 5,000 candles per request, pages backward until the provider confirms no older history remains, repairs detected internal gaps, and requests only the range after the persisted newest candle for incremental updates. A provider-specific oldest-history cursor prevents repeated historical downloads. It observes a conservative 15-second delay between provider calls. Configure GitHub Actions secrets `TWELVE_DATA_API_KEY` and `GOLD_SCHEDULER_TOKEN`; the latter must match the Cloudflare `GOLD_SCHEDULER_TOKEN` secret. The scheduled job writes through the authenticated `POST /api/market/data-backfill` endpoint.

Read provider-specific stored history with `GET /api/market/candle-history?pair=EURUSD&timeframe=1h&from=<ISO>&to=<ISO>`. Historical records retain their source provider; do not merge different price bases into a synthetic candle. The live Bitget CFD candle endpoint also persists supported interval observations under `bitget_cfd` separately from Twelve Data and Alpha Vantage spot-FX records. These venue-specific candles are visible in pair completeness reports but are excluded from spot-provider parity comparisons.

## Completeness
`GET /api/market/data-health` returns one report per supported pair at the selected timeframe (default `1h`). A focused report is available with `?pair=EURUSD&timeframe=15m`. The all-pairs report includes the supported research pairs, every user-selected CFD pair and every pair already observed in the candle store. CFD symbol suffixes are normalized to the six-letter currency pair. It includes provider-specific coverage, first/last candle, last fetch, freshness, exact detected missing ranges, estimated missing candles and independent spot-provider parity. A configured provider is not counted as reliable merely because its key exists.

## Operational boundary
This release adds durable capture and observability to the existing validated FX feed. It does not fabricate missing candles, average incompatible price bases or loosen live-order freshness checks. Historical backfill is incremental and quota-limited. Provider identity is retained and writes are idempotent.
