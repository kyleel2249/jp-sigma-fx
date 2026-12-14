# Trade-entry governance hardening

## Invariants
London and New York remain the only automated entry sessions. Their 15-minute structure/bias, timeframe direction, sweep/reclaim, displacement/FVG, CVD/tape, London retest/classification, freshness, spread/slippage, risk and provider quota requirements are unchanged. Live remains enabled; STOP_LOSS_ENABLED remains false; existing department profit-lock TPSL settings are unchanged.

## Evidence-family deduplication correction
A direction-conflicting signal no longer reserves its correlation group. The group is reserved only after direction matches. Correlated indicators still count once; opposing evidence does not vote. This fixes a false negative where an earlier wrong-way indicator suppressed a later valid signal in the same group.

## Breakout/retest calibration
Continuation defaults are now 1.5 ATR impulse, 0.05 ATR close-through buffer, 0.40 breakout body ratio, 50% maximum penetration, 0.35 ATR retest tolerance, 0.25 rejection-wick ratio and 32-bar wait. Wick-only breaks remain invalid; the 1h trend, confirmed retest and rejection remain mandatory. Pair/session-specific overrides remain supported. These defaults increase candidate coverage; they do not imply profitability and still require walk-forward and 2x-cost qualification.

## Economic-event alternatives
The existing high-impact-only, traded-currency matching policy should remain event-specific rather than applying a blanket USD blackout to every pair. Suggested alternatives:
- Conservative: 30 minutes before / 15 minutes after a confirmed high-impact event affecting either currency.
- Balanced: 15 minutes before / 10 minutes after; extend only for CPI, employment and central-bank decisions where the pair is sensitive.
- Adaptive: derive windows from event class, realized volatility and measured spread; extend only while spread/volatility remains abnormal.
A failed calendar feed must be represented as unknown, never as a clean calendar. Do not globally halt every pair just because an optional feed is down; retain fresh-price, spread/slippage, session confirmation and risk gates, and expose the unknown event status for operator policy. News headlines are not substitutes for scheduled release timestamps.

## Strategy qualification
Insufficient OOS trades means insufficient evidence, not a failed strategy. Keep the existing paper/live qualification thresholds, sealed holdout, 2x-cost, drawdown, regime, execution and owner-approval gates. Candidates should collect independent paper-forward evidence until they can be judged; do not convert a low sample into terminal rejection or bypass full Live qualification.

## Market-data and provider-quota alternatives

Keep the configured Twelve Data request ceiling at 8 requests/minute. Improve throughput without raising the quota by:
- coalescing identical pair/timeframe requests across bots and agents into one in-flight fetch;
- using a shared priority queue (active London/New York execution pairs first, then context pairs, then research);
- caching validated closed candles by pair/timeframe and reusing the last-good series only within its explicit freshness limit;
- applying provider-aware exponential backoff with jitter after 429/5xx responses, rather than retry storms;
- reserving quota headroom for order-time validation and reconciliation instead of letting background scans consume every request;
- recording provider, candle close time, age, fallback source and rejection reason for every candidate.
If another provider is later configured, use it only after schema, timestamp, spread and candle-integrity validation. A fallback can restore a missing observation; it must not disguise stale prices or claim that daily bars are tick-level CVD/tape data. Never exceed the configured provider quota.

## Production economic-event configuration

The runtime supports a compact `EVENT_BLOCK_MINUTES` value: a number such as `30` preserves the legacy 30/30 window; `20/10` means 20 minutes before and 10 minutes after. Optional per-side environment overrides remain supported for deployments that inject them directly. This avoids adding more Cloudflare variables while retaining the 64-variable budget.

Recommended starting profiles for evaluation, not automatic strategy approval:
- Ordinary high-impact scheduled releases: 20 minutes before / 10 minutes after.
- CPI, employment/NFP, central-bank rate decisions and press conferences: 30 minutes before / 20 minutes after.
- Calendar unavailable or stale: mark event risk as unknown, retry/fallback to a second configured calendar, and do not label it as a confirmed event. Keep the existing market-data freshness and execution checks; never infer a clear event window from missing calendar data.
- Expand the post-release window only when measured spread, volatility or slippage remains abnormal; shorten it only after the feed is fresh and execution conditions have normalised.

The initial deployed default remains 30/30 until explicit repository variables are set. This avoids silently weakening or widening the current event policy.
