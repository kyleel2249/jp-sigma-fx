> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Trade-entry governance hardening

## Invariants
Automated entries are accepted in every session (Asia, London, New York). The 15-minute structure/bias, timeframe direction, sweep/reclaim, displacement/FVG, CVD/tape, London retest/classification, freshness, spread/slippage, risk and provider quota requirements are unchanged. Live remains enabled; STOP_LOSS_ENABLED remains false; existing department profit-lock TPSL settings are unchanged.

## Evidence-family deduplication correction
A direction-conflicting signal no longer reserves its correlation group. The group is reserved only after direction matches. Correlated indicators still count once; opposing evidence does not vote. This fixes a false negative where an earlier wrong-way indicator suppressed a later valid signal in the same group.

## Breakout/retest calibration
Continuation defaults are now 1.5 ATR impulse, 0.05 ATR close-through buffer, 0.40 breakout body ratio, 50% maximum penetration, 0.35 ATR retest tolerance, 0.25 rejection-wick ratio and 32-bar wait. Wick-only breaks remain invalid; the 1h trend, confirmed retest and rejection remain mandatory. Pair/session-specific overrides remain supported. These defaults increase candidate coverage; they do not imply profitability and still require walk-forward and 2x-cost qualification.

## Economic-event alternatives
The existing high-impact-only, traded-currency matching policy should remain event-specific rather than applying a blanket USD blackout to every pair. Suggested alternatives:
- Conservative: 30 minutes before / 15 minutes after a confirmed high-impact event affecting either currency.
- Balanced: 15 minutes before / 10 minutes after; extend only for CPI, employment and central-bank decisions where the pair is sensitive.
- Adaptive: derive windows from event class, realized volatility and measured spread; extend only while spread/volatility remains abnormal.
A failed calendar feed is represented as unknown/stale, never as a clean calendar. The default degraded policy permits an entry only after all non-calendar requirements pass; confirmed high-impact events still block. ENTRY_POLICY=strict is an explicit owner override that blocks when every calendar provider is unavailable. A last-good calendar is retained for at most six hours and is visibly marked stale; it is not represented as current. News headlines are not substitutes for scheduled release timestamps.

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
- Calendar unavailable or stale: use a last-good calendar for at most six hours, mark it stale, retry/fallback to the second configured calendar, and do not label it as current or clear. The default degraded policy avoids a blanket outage lock while retaining all session, setup, quote, spread, slippage and risk gates; set ENTRY_POLICY=strict when an operator explicitly prefers fail-closed calendar behaviour.
- Expand the post-release window only when measured spread, volatility or slippage remains abnormal; shorten it only after the feed is fresh and execution conditions have normalised.

The initial deployed default remains 30/30 until explicit repository variables are set. This avoids silently weakening or widening the current event policy.


## Entry-gate deduplication and execution boundary

Directional family metadata now requires three independent families in New York and London, with market structure and liquidity represented plus momentum or order flow. This removes a redundant fourth family-metadata vote: the actual New York setup still requires 15m structure/BOS, sweep/reclaim, displacement/FVG, CVD and tape aggression; London still requires sweep, displacement, retest, setup classification and its order-flow confirmation. H4/H1/M5 direction, freshness, spread/slippage, risk and market-data requirements remain intact.

The scheduled fx-scan retest endpoint remains a signal journal, not a Live order executor. It has no authenticated user identity or owner-approval context and must not bypass the authenticated Forex CFD order endpoint. Live execution is available only through that authenticated route after strategy approval, selected-pair, session, evidence, quote, account, position, exposure and idempotency checks. Connecting a scheduler-generated retest signal to a user-authorized execution client is a separate handoff integration; changing signal_only to a direct server order would bypass the identity/approval boundary and is deliberately not done by this change.
