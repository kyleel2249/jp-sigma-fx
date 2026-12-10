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
The score is information only; it does not change any weight.

The server-side runner prints the same vote beside each Day signal. It has candles only, so order flow abstains.
