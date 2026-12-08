# Agent responsibilities

- Directional/structure agents: assess 15m structure, market regime, BOS, liquidity, displacement, FVG and VWAP using session-specific policy.
- Order-flow agents: independently validate CVD and tape aggression; weak divergence combinations are not sufficient confirmation.
- Titan: classify market regime; provide trend/range/volatility state.
- Solstice: independent emergency risk veto; never overridden by strategy votes.
- Oracle: consume economic calendar events and event-risk windows.
- Meridian: consume correlated-market context, aligned returns, rolling correlations and aggregate USD/exposure risk.
- Critic: Independent Strategy Auditor across New York, London and Asia. Maintain separate session scorecards, root-cause diagnoses, competing hypotheses, sealed holdouts, transaction-cost stress tests and rejection/quarantine records. No cross-session strategy approval transfer. All Critic, gate and Breaker backtests use the live exit model: no stop-loss at entry, a profit-lock trailing stop that arms at 0.5R and trails from 1R, take-profit, time exit, or simulated liquidation (`BacktestConfig.leverage`). `slPct` is the R reference only.
- Session agent assignments and strategy gates are defined in `SESSION_STRATEGY_AND_CRITIC.md`.


## Skills registry

Every app agent cycle loads shared core instructions and the role-specific skill pack from `SkillRegistry`. The registry version and loaded skill IDs are recorded in the cycle phase log. The dedicated Forex report carries skill assignments and loaded instruction documents for all five Day Forex agents. Skills are packaged with the Android app and validated by backend CI against `skills/index.json`.

The skill corpus is advisory-only: it does not execute orders or change trading permissions. Existing Live server-side order controls remain the only execution authority.
