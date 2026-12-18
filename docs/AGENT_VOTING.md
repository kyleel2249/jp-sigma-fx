> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Independent evidence-based agent vote

Every strategy order that goes through the order repository (agent loop, departments, day-style tests, FX retest agents,
Forex CFD and perpetual agents, spot FX Demo) is also judged by six agents from fresh closed candles.

## The agents

| Agent | Reads | Votes when |
| --- | --- | --- |
| Structure | candles | a break of structure in the last 40 candles is still held beyond EMA50 |
| Liquidity | candles | a sweep in the last 12 candles has not been closed through |
| Momentum | candles, volume | 8-candle move of 1.5 ATR with an impulse candle at 1.2x volume (2.5 ATR when the feed has no volume), RSI agreeing |
| Order flow | real trade prints, book | at least 20 prints with one-sided aggression and no opposing book; never inferred from candles |
| Execution (gate) | live price, book | price within 1.5 ATR of the last close and spread at most 15 bps; Forex CFD quotes are checked by the server |
| Risk (gate) | candles, stop distance | regime is not volatile, thin or unknown, and the stop is at least 0.5 ATR |

## Independence and evidence

* Directional agents receive market data only: no proposed side, strategy, signal tags or other votes.
* A vote must state what was observed. Missing data is an abstention, never support.
* Votes resting on the same candle count once. A candle read both ways counts for neither side.
* Approval needs 2 independent observations for the side, more for than against, and both gates passed.

## Effect

Set on the Agents tab: **Record only**, **Stop Demo orders** (default, the same rule as the other strategy checks) or
**Stop Demo and Live**. With the default, a failed vote never stops a Live order sent directly, but a stopped Demo order is
not mirrored to Live. When candles cannot be read the result is `NO_DATA`, audited as a technical failure, and it is treated
like a failed vote.

Manual orders are not voted on. Pure Test positions are not voted on either, because that mode runs with veto layers off.

## Audit and scoring

Each vote is written to the decision audit and kept on the phone (last 200) with a SHA-256 of its content. Once 12 more
candles have closed (read the next time that market is voted on), each directional agent's call is scored against the move.
Only moves over 0.02% are used for weighting, so noise does not count as a right call.

## Track-record weighting

Set on the Agents tab: **Also weigh track record** (default) or **Count observations**. Each agent's accuracy is estimated
with a Beta(4, 4) prior and shown with a 90% range. After 20 scored calls an agent is *proven* when the chance it beats a
coin flip is at least 90%, *discredited* when it is at most 10%, otherwise *unproven*. Weights: unproven 1, proven 1 plus the
log-odds of its accuracy (at most 2), discredited 0.

The count rule always runs first. Weighting then also requires 2 supporting observations from agents that are not
discredited, and weighted support greater than weighted opposition. It can refuse an order the count rule approved, never
approve one it refused, and with no scored history it changes nothing.

The server-side runner prints the same vote beside each Day signal. It has candles only, so order flow abstains.
