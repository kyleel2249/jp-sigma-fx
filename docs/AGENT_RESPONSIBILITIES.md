# Agent responsibilities

- Directional/structure agents: assess 15m structure, market regime, BOS, liquidity, displacement, FVG and VWAP using session-specific policy.
- Order-flow agents: independently validate CVD and tape aggression; weak divergence combinations are not sufficient confirmation.
- Titan: classify market regime; provide trend/range/volatility state.
- Solstice: independent emergency risk veto; never overridden by strategy votes.
- Oracle: consume economic calendar events and event-risk windows.
- Meridian: consume correlated-market context, aligned returns, rolling correlations and aggregate USD/exposure risk.
- Critic: Independent Strategy Auditor across New York, London and Asia. Maintain separate session scorecards, root-cause diagnoses, competing hypotheses, sealed holdouts, transaction-cost stress tests and rejection/quarantine records. No cross-session strategy approval transfer.
- Session agent assignments and strategy gates are defined in `SESSION_STRATEGY_AND_CRITIC.md`.
