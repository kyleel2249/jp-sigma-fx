> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Live Floor

A pinned panel above the **Trade** and **Agents** tabs that shows the agents working in real time.

## What you see
- 12 nodes, one per real agent role in the cycle: Research, Coder, Tester, Critic, Breaker, Price, Fundamentals, Macro, Skeptic, Execution, Review, Ledger.
- When an agent logs a phase, its node lights up, ripples, and a particle travels from the previous agent to it. Analysts glow green (support) or red (oppose or veto). Agents that wrote failures to the hypothesis ledger send a pulse to the Ledger node.
- The center shows the symbol and, while a Demo position is open, its live PnL from the broker mark price, with a stop-loss to take-profit gauge underneath.
- Entries, exits and risk-guard blocks trigger a burst. A tape lists the last four events with real timestamps.
- Idle agents only breathe slowly; nothing moves to imply trading that is not happening.

## Where the data comes from
`AgentActivityBus` receives only real events:
- `AgentsHub.runCycle` publishes the phases the agents actually logged and the final decision.
- `AutonomousTradeEngine.openScalpPosition` publishes each Demo position open (TP/SL levels use the strategy's own percentages when the open follows a TRADE decision, since those are what the exit logic enforces).
- `AgentsHub.onTradeClosed` publishes each close with its PnL.

## Honest limits
- A cycle computes in milliseconds, so playback is paced for readability. Tape times are real.
- Cycles on simulated candles are labelled `SIMULATED`. Demo fills are simulated. Live orders do not open a local position, so they do not appear as an open position here.
- The auto-trading loop lives in the Trade tab and stops when you leave it. Watch the full animation on the Agents tab for cycles you run there, or expand the panel on the Trade tab while Auto is on.
- Animations are turned off when the system animator scale is 0.

Run `cd app && ../gradlew testDebugUnitTest` for `AgentActivityBusTest`.
