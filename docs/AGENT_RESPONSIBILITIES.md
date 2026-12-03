# Agent and bot responsibilities

Source of truth in code: `app/src/main/java/com/scalper/bot/engine/Responsibilities.kt` (checked by `ResponsibilitiesTest`).

## Day-trading agents

| ID | Responsibility |
|---|---|
| day_atlas | Higher-timeframe and 15m market structure |
| day_vega | Liquidity levels and sweep/reclaim confirmation |
| day_vector | Breakout, displacement and retest validation |
| day_lyra | UTC day-open range and opening-range behaviour |
| day_sage | Day-trading signal quality and strategy coordination |

## Scalping bots

| ID | Responsibility |
|---|---|
| bot_nyx | Order-book imbalance and liquidity persistence |
| bot_vega | Liquidity sweep and rejection |
| bot_cipher | BOS, CHoCH, FVG and order-block structure |
| bot_razor | Execution costs and spread veto |
| bot_pulse | Relative volume and momentum expansion |
| bot_wraith | RSI exhaustion and reversal context |
| bot_vector | Breakout and retest entries |
| bot_shade | VWAP deviation and mean reversion |

## Alpha agents

| ID | Responsibility |
|---|---|
| agent_atlas | Independent higher-timeframe context |
| agent_lyra | Session and opening-range context |
| agent_kestrel | EMA and VWAP trend confirmation |
| agent_morpheus | Momentum exhaustion |
| agent_oracle | Economic calendar and event risk |
| agent_titan | Risk and market-regime classification |
| agent_solstice | Independent risk monitoring and emergency veto |
| agent_meridian | Correlation and exposure analysis |

## Critic

Strategy research, failure diagnosis and independent validation.

## Behaviour notes

- `agent_titan` classifies the market regime and approves only trending or ranging conditions inside the risk budget.
- `agent_solstice` re-checks the risk limits on its own and vetoes every new trade on a breached limit or when ATR exceeds 2.5x the window average.
- Day-agent trigger rules and thresholds are unchanged; only their stated responsibilities were assigned.
