> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Setup lab: each Day setup tested on its own

The Day department's backtest only sees what the council finally approves, so it cannot show whether **Magic Lines**
(Vega), the **session cycle** (Lyra) or **break-and-retest** (Vector) earn by themselves. The Strategy Lab now replays each
setup's raw signal (`lab/LabSetups.kt`) with no council and no other bot, through the same model as every lab strategy:

- A signal on a closed 15m candle opens the trade at the **next** open (no look-ahead). Costs are paid on both sides and
  exits follow `ProfitLockExit` (structural stop, profit-lock trail, TP ladder, time exit only in profit, simulated liquidation).
- The setup's own stop and target are used; the time limit is the Day department's.
- The result is judged by the lab's gates: enough trades, profit factor, edge versus luck, out-of-sample data,
  walk-forward stretches, Monte Carlo, 1.5x/2x cost stress, regime and session breakdowns, buy-and-hold benchmark.
- Each backtest run tests every setup on every selected symbol's 15m candles. Setups appear in the lab list as
  `Magic Lines (Vega)`, `Session cycle (Lyra)` and `Break and retest (Vector)`, and can be forward-tested like any other
  strategy (only candles that arrive after the test started count; forward results are compared with the backtest).

A setup verdict of PROFITABLE or ESTABLISHED is evidence about the setup alone. It does not change any Live gate by itself:
orders still pass the council, the Day-squad Live switch, the promotion/validation gates, the risk guard and exchange-side
protection. Use the verdicts to decide what to keep on Demo, what to forward-test and what to leave off Live.
