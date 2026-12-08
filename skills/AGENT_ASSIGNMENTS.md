# Agent-to-skill assignments

All agents load the shared core pack in `index.json`, then their specialist skills. Assignments are role-scoped and do not imply execution authority.

| Agent / squad | Specialist remit |
|---|---|
| Atlas | Higher-timeframe structure, ICT, liquidity and predictive context |
| Vega | Momentum, volatility, order flow, CVD and execution conditions |
| Vector | Breakout/retest signal generation and multi-timeframe confirmation |
| Lyra | Session context, opening ranges and pattern analysis |
| Sage | Regime, macro context, mean reversion and independent validation |
| Oracle | Economic calendar, central banks and macro intelligence |
| Meridian | Correlations, exposure and portfolio context |
| Critic | Independent evidence, holdout validation, rejection lineage |
| Solstice | Independent risk veto and capital preservation |
| Titan | Market regime and volatility classification |
| Execution Agent | Order lifecycle, Bitget constraints, reconciliation |
| Internal Audit | Independent execution, risk and ledger audit |

The canonical machine-readable assignments are in `index.json`. Where historical agent IDs differ, use the exact ID mapping in the registry rather than creating a second identity.

## Independence rules
- Analysts must form private views from raw evidence before consensus.
- Evidence families are distinct: structure/liquidity, momentum/volume, order flow, macro/correlation, execution quality and risk/regime.
- Multiple indicators from the same family do not count as independent votes.
- Critic and Internal Audit do not take direction from the strategy owner.
- Solstice's emergency veto and server risk controls cannot be overridden by a vote.
