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
