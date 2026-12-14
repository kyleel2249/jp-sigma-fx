# Directional governance

One rule decides which side JP Sigma trades. It was written after the 14 December report, where bearish evidence on
5m, 15m and 1h coexisted with an Execution Agent `TRADE LONG` and an intelligence score of 0/100.

## What is enforced

| Rule | Where | Relaxed by OPEN? |
| --- | --- | --- |
| The traded side equals the side 5m and 15m candle intelligence, the 5m/15m strategy consensus and the AMD distribution phase approve | `AgentCycle` via `DirectionalGovernance.reconcile` | No |
| A 1h structure or 1h strategy consensus that opposes the side blocks it | same | No |
| An intelligence score of 0 on 5m or 15m means wait | same, plus the server (`intelligence_not_approved`) | No |
| Missing 5m, 15m or 1h history fails closed | same | No |
| A counter-trend side needs a complete reversal: sweep, reclaim, displacement, FVG, BOS, retest, CVD and tape aggression | `AgentCycle`, `SessionRuntime.evaluate`, server `evaluateSessionSetup` | No |
| Score or confidence below its floor | `AgentCycle` (`Multi-timeframe quality floors`) | Yes, counted as a pass-through |
| The order intent side equals the approved side and does not oppose the shared consensus | `AgentCycle`, final check | No |

## Trend-following priority

Strategies that have an entry signal are ranked before any is tried. A candidate that agrees with the shared consensus leads,
and in a trending regime continuation outranks fading the trend, so a downtrend is not defaulted to LONG mean-reversion.
A candidate that is refused does not end the cycle: the next-ranked candidate is evaluated, so a valid SHORT continuation
is no longer hidden behind an earlier LONG signal.

## Audit

Every cycle records, in `CycleReport.evaluations` and the agent phase log:

- `Directional priority`: the ranked candidates with their priority;
- `Timeframe reconciliation <side> <strategy>`: the 5m/15m/1h candle and strategy readings and the exact reasons a side was refused;
- `Countertrend reversal permitted`: why an opposite-side trade was allowed, with the evidence;
- `Candidate <strategy> <side>`: why each refused candidate was not taken;
- `Final direction consistency`: the order side against the approved side and the shared consensus.
