# GBPUSD MTF setup state

The strategy rules in `ForexMultiTimeframeBreakRetest` are unchanged. Each evaluation now also returns the evidence behind
its answer (`MtfEvidence`), and `MtfSetupTracker` links successive evaluations into one setup lifecycle.

## Stages
`WAITING_BREAKOUT -> BREAKOUT_CONFIRMED -> CONFIRMATION_PENDING -> ENTRY_READY`, with `H4_NEUTRAL`, `FAILED`, `EXPIRED` and
`DATA_UNAVAILABLE`. Every `FAILED` or `EXPIRED` carries a reason: breakout no longer holds, later close back inside the zone,
H4 direction changed, H4 zone rolled past the breakout, breakout older than 8 H1 candles, retest older than 12 M5 candles,
or not evaluated for more than 3 hours.

A data outage does not change the tracked setup.

## When it evaluates (live phone loop)
| Stage | Next evaluation |
|---|---|
| H4 neutral, waiting for breakout, failed | next H1 close |
| Breakout confirmed, confirmation pending | next M5 close |
| Entry ready, data unavailable | next scan (60 s), as before |

Scans in between reuse the answer and are not written to the audit. Turning auto-trading on again clears the cache.

## Where to see it
Trade page: **GBPUSD setup state** and **Why no trade?**. The decision audit records the evidence with each evaluation and each
stage change, and reports distinct market conditions separately from evaluation counts.

## Known behaviour of the strategy (not changed)
- The H4 zone is the high/low of the 20 H4 candles before the latest one, so it moves as H4 candles close. A breakout can
  therefore expire before 8 H1 candles pass.
- Each newer H1 close beyond the zone becomes "the breakout", which restarts the M5 retest window.

Changing either would change which trades are taken and needs a backtest first.
