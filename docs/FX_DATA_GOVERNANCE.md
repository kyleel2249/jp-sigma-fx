# FX data governance

## Durable observations
Migration 0016 adds provider-separated candle observations keyed by pair, timeframe, provider and candle-open timestamp. Successful validated live-feed responses are appended/upserted by provider; the latest-candle cache remains a fast path. Historical rows are never merged across providers, so a venue CFD and a spot reference remain distinct observations.

## Session-aware polling
`marketDataPriority()` marks London, New York and their overlap using IANA time zones (including daylight-saving changes). The recommended cadence is 15 seconds in the overlap, 30 seconds in either major session and 5 minutes otherwise. Economic calendars use a 15-minute baseline and a 1-minute cadence in the 30-minute release window; publication timestamps, not arbitrary high-frequency polling, drive the accelerated window.

## Economic vintages and backtests
Each observed event snapshot is stored with its source, scheduled release timestamp and observation timestamp. The first observed actual is the original value; later actual values are retained as later vintages. Query `GET /api/market/economic-vintages?asOf=<ISO timestamp>` to reconstruct only information available at a historical decision time. Backtests must use this endpoint's as-of value, never the latest revised value.

## Completeness
`GET /api/market/data-health` returns one report for each configured pair/timeframe. A focused report is available with `?pair=EURUSD&timeframe=15m`. It includes provider-specific coverage, first/last candle, last fetch, freshness and estimated gaps. A configured provider is not counted as reliable merely because its key exists.

## Operational boundary
This release adds durable capture and observability to the existing validated FX feed. It does not fabricate missing candles, average incompatible price bases or loosen live-order freshness checks. Full provider-specific historical backfill should be scheduled against provider-supported date windows and quota limits; it must retain provider identity and use idempotent candle keys.
