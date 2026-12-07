# Day Trading squad: independent assessments and the weighted council

The Day department (15m candles, 1h/4h context resampled from them) runs in two stages, in `DayCouncil.kt`.

**Stage 1: each bot assesses on its own.** Every bot reads the same closed candles and builds its own view: a direction
(long, short or none), a conviction from 0 to 100, whether its evidence is an entry-grade trigger, the evidence for, the
concerns against, and its own stop and target. No bot ever receives another bot's view, so a bot cannot copy a colleague
and cannot reject a trade because a colleague did. A bot's status comes only from its own view and its own risk policy.

| Bot | Primary responsibility | Reads |
|---|---|---|
| Atlas | Higher-timeframe market structure and directional bias | 1h/4h/15m trend, BOS/CHoCH, latest 1h break, structural stop and 1h liquidity-pool target |
| Vega | Liquidity sweeps, inducement and liquidity targets | Sweeps (stop runs, equal highs/lows, prior-day levels), inducement traps, distance to the next 1h liquidity pool, the 1h Magic Lines setup |
| Vector | Breakouts, displacement and retest confirmation | Displacement candles, FVG/order-block retests, close-only breakouts of the prior 20-bar range, volume expansion, the 15m break-and-retest setup |
| Lyra | Session timing, opening ranges and institutional cycles | London/New York execution window, Asia range sweep/breakout, London and New York opening ranges, the Asia → London → New York cycle |
| Sage | Fundamental context, regime assessment and independent validation | 15m institutional candle intelligence, the 16 advisory personas, VWAP and value, market regime, macro/event context when a feed is supplied |

Sage never starts a trade (it confirms or contests). Without a macro/event feed Sage says "fundamentals abstain"
instead of inventing fundamentals; pass `ContextInputs` to `DayTradingSquad.evaluate(series, paused, context)` to enable it.

**Stage 2: the council combines the findings.**

- Weights: Atlas 0.25, Vega 0.20, Vector 0.20, Lyra 0.15, Sage 0.20. A bot's vote is weight × conviction.
- Only views with 55+ conviction count (the same line the app uses for "low confidence" advisory votes). Weaker views
  and bots with no view are abstentions and never veto.
- The side with the larger weighted score is the candidate. Bots that agree at 55+ **support**; bots that hold the opposite
  view at 55+ **dissent**, and their assessment (status `REJECTED`) lists their own evidence.
- Consensus = (weighted conviction behind the candidate − weighted conviction against it) ÷ weight of the bots holding a
  view, plus 4 when BOS/CHoCH, a liquidity sweep, a FVG/order-block retest and institutional confirmation all stand together.
- Entry requires consensus ≥ 60, at least one entry-grade trigger among the supporters, and either
  - corroboration: two supporters with combined weight ≥ 0.45 and dissent < 0.35, or
  - a bot trading its own confirmed setup (break-and-retest, Magic Lines, session cycle) with dissent < 0.20.
- The owner is the supporting trigger bot with the highest weight × conviction whose own risk policy accepts its own stop
  and target (`maxStopPct`, `minRewardRisk`) and whose score floor (`minScore`) the consensus meets. The department score is the
  consensus. Shared risk, exposure, session, approval and execution gates still decide whether an order is sent.

Statuses per bot: `QUALIFIED` (supports, risk accepted), `WAITING` (no view, or below 55), `REJECTED` (dissents with its
own evidence), `RISK_BLOCKED` (its own policy refuses its own stop or target). The department note and
`DeptDecision.council` carry the arithmetic (long and short scores, support and dissent weight, owner, outcome).
The scheduled runner forwards the consensus, supporters and dissenters to `/api/strategy/dept-run` (they appear in the
signal journal and the Telegram alert) and logs the council minutes (`DayCouncilMinutes.of(decision)`): each bot's own status,
evidence and concerns, then the weighted arithmetic. Tests: `DayCouncilTest` (decision rules) and
`DayCouncilIndependenceTest` (analysts on candles are independent of each other and of their order, paused tags are ignored,
status never depends on a colleague, minutes).

Limits: the app's auto-trader does not yet pass a macro/event feed to Sage (the call site is in `AutoTradeController`),
so Sage's fundamental inputs are active only where `ContextInputs` is supplied. Weights and thresholds are fixed,
documented heuristics, not tuned on live results; validate them with the Strategy Lab before relying on them.
