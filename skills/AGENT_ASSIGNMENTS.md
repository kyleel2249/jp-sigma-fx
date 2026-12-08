# Agent-to-skill assignments

All agents load the shared core skills declared in `index.json`, then their specialist assignments. Assignments describe expertise. In addition, every agent except Critic and Internal Audit holds `demo-trading` and `live-trading`, which permit order placement through the central pipeline.

| Agent | Specialist remit |
|---|---|
| Atlas | Higher-timeframe structure, ICT, liquidity and predictive context |
| Vega | Momentum, volatility, order flow, CVD and execution conditions |
| Vector | Breakout/retest signal generation and multi-timeframe confirmation |
| Lyra | Session context, opening ranges and pattern analysis |
| Sage | Regime, macro context, mean reversion and independent validation |
| Oracle | Economic calendar, central banks and macro intelligence |
| Meridian | Correlations, exposure and portfolio context |
| Critic | Independent evidence, holdout validation and rejection lineage |
| Solstice | Independent risk veto and capital preservation |
| Titan | Market regime and volatility classification |
| Execution Agent | Order lifecycle, Bitget constraints and reconciliation |
| Internal Audit | Independent execution, risk and ledger audit |

## Independence
Analysts form private views from raw evidence before consensus. Evidence families remain distinct: structure/liquidity, momentum/volume, order flow, macro/correlation, execution quality, and risk/regime. Indicators from one family do not count as independent votes. Critic and Internal Audit are independent of strategy owners. Solstice and server risk controls cannot be overridden by consensus.
