> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Trading Desk

Package `com.scalper.bot.desk`: pure Kotlin (no Android), covered by `DeskTest`.

## Departments and agents

| Department | Agents |
|---|---|
| Day Trading | Trend following, SMC trading, Breakout trading, Session trading, Pullback trading |
| Scalping | Momentum scalping, Liquidity scalping, VWAP scalping, Order-flow scalping, Microstructure signals |

Each agent has its own signal logic (`Signals.kt`) and its own parameter space.
Order-flow and microstructure agents use **candle-derived proxies** (volume delta from where the close sits in the range,
range compression/expansion). Backtests have no tape or historical order book, so this is stated, not hidden.
The live order-book strategy elsewhere in the app is unchanged.

## Market regime detection

`RegimeDetector` reads candles only: TRENDING, RANGING, VOLATILE, LOW_LIQUIDITY (or UNKNOWN with too little history).
Checked in order: thin volume, volatility spike, then trend versus range by Kaufman efficiency. Thresholds are fixed heuristics.
An agent is muted outside the regimes its style is built for; in LOW_LIQUIDITY and UNKNOWN nobody trades.

## Strategy research laboratory

`AgentLab` searches each agent's own parameter space with its own seeded random stream (independent research).
History is split 60% design / 20% validation / 20% sealed. Selection uses design and validation only;
the single chosen finalist is tested once on the sealed slice. Promotion needs sealed PF >= 1.15, 8+ trades, positive net and
50% retention of the design PF. Costs: 0.06% fee per side plus 0.02% slippage (the app's `BacktestConfig`).

A promoted agent goes to **PROBATION** (Demo only), never straight to live.

## Performance intelligence

Per agent: trades, win rate, profit factor, net %, max drawdown, expectancy, t-statistic, losing streak.
Per department: pooled results, active and suspended counts, best agent.
Only DEMO and LIVE outcomes are verified and ranked; sealed backtest results are shown but never ranked.
An agent needs 20 verified trades to be ranked (ordered by t-statistic).

## Retirement and recovery

- **Suspend** an ACTIVE agent on: 7 consecutive losses, profit factor < 0.8 over the last 20 trades (judged from 10), or window drawdown > 8%.
- **Investigate**: loss share by regime and exit reason, with a hypothesis (regime mismatch, stop-outs, no follow-through, general decay) and a recommendation.
- **Recover**: the next research round re-runs the lab with a new seed; passing the sealed test moves it to PROBATION;
  15 verified trades with PF >= 1.1 and positive net re-activate it, otherwise it is suspended again. Nothing is deleted.

## Shared intelligence

`TradingDesk.scan` posts every agent signal to a shared board (`intelligence(symbol)`) and returns weighted consensus per
department and overall (needs 2+ ACTIVE voters and 60% of the weight on one side).

## Forward paper trading (how agents earn verified results)

`ShadowBook` trades each PROBATION and ACTIVE agent's signals on a simulated book using live candles, with the backtester's
conventions and costs: entry at the open of the candle after the signal, stop assumed first when one bar touches both
stop and target, exit on stop, target or the agent's holding limit. One trade per agent per symbol; a signal candle is acted on once.
Signals use only closed candles (the forming candle supplies only the entry open), which a test enforces.
These results are recorded as DEMO outcomes: they are what probation, activation, suspension and the leaderboard are judged on.

## Runtime and storage

`DeskRuntime` starts from `AppGraph.init`. Every 60 seconds it reads 1000 Bitget 5m candles for the department pair (GBPUSDUSDT, the only instrument),
runs `DeskCycle.step` per symbol (finish trades, judge agents, read regime and signals, open new paper trades), saves state to
`files/desk/desk.tsv` (agents, outcomes, events and open paper trades), and publishes a `DeskView` to the Home panel.
Research runs on the GBPUSDUSDT window for agents that are UNPROVEN or SUSPENDED, at most every 6 hours (or on "Re-run research"),
so repeated attempts cannot be used to fish for a lucky sealed result. Outcomes are capped at 3000 and events at 500.
Promotions, activations, re-qualifications and suspensions are also posted to the Trading Floor activity feed.

## Status

- Implemented and unit tested (44 desk tests, run on the JVM): regime detection, the ten agents, lab, performance, lifecycle,
  forward paper trading, persistence codecs.
- Wired: background runtime, on-device storage, Home panel (regimes, consensus, departments, agent standings, failure
  investigations, activity log, manual research button).
- **Not connected to order execution, by design.** The desk never places an order and its consensus is advisory. Bot and
  agent trades closed by the existing execution path are not attributed to desk agents, so they are not in these results.
  Letting desk consensus influence real entries is a separate decision that should follow weeks of verified forward results.
- Not verified on a device: the Compose panel and the runtime loop compile-checked only through CI; no run on a handset yet.
- Forward results are paper results on public candles. They exclude real exchange effects such as partial fills and queue position.

## Verification upgrades and live integration

**Realistic paper fills** (`Fills.kt`). Each paper trade is costed from the live Bitget order book: half the spread plus the price impact of walking the book for a simulated 1,000 USDT, and funding for every candle held (the exchange's live rate when the ticker has one, otherwise an assumed 0.01% per 8h, labelled as assumed). A quote can only make a fill worse than the backtester default, never better.

**Multiple-testing guard** (`LabConfig.requiredSealedPf`). The sealed-test profit factor an agent must reach rises by 0.03 per natural-log unit of the total variants it has tried across all research rounds (`DeskAgent.trials`). Promotion also needs the rules not to lose money on the sealed slice of other symbols (cross-symbol confirmation).

**Walk-forward re-validation** (`WalkForward`, `TradingDesk.revalidate`). Every research round re-tests ACTIVE agents' frozen rules on three consecutive fresh folds; a majority of losing folds sends the agent back to PROBATION (no live weight) until it re-earns ACTIVE on verified trades.

**Regime-conditional parameters** (`AgentLab.researchRegime`). For each regime an agent suits, parameters are searched on that regime's bars only and kept only if they pass the same sealed test. The scan uses them in that regime, otherwise the agent's general parameters.

**Correlation-aware consensus** (`Correlation`). Voters whose recent signal histories move together are down-weighted (weight / (1 + summed positive correlation)).

**Ensembles** (`AgentLab.researchEnsemble`). Agents that failed alone can be paired with a confirming partner style from their department (partner must agree within the last 3 candles). A pair joins only if it passes the same tests, as a PROBATION agent, up to four at a time.

**Capital allocation** (`Allocation`). ACTIVE agents carry a 0 to 1 weight from verified t-statistic and drawdown. Other statuses carry 0.

**Live trading integration** (`DeskAdvisor`, `DeskRuntime.advise`, `AutoTradeController`). Before sizing a live or Demo order (agent-loop and department entries), the bot asks the desk for a vote on that symbol and side. The desk can only resize: x1.15 at most when verified agents agree, x0.60 at least when they disagree, never above the configured capital, and x1.00 when there is no consensus, no verified weight, bad data or any error. It never vetoes or delays an order. The risk gate, SafetyGate, order ledger and exchange-side TP/SL still evaluate the final size. Pure-strategy test mode is untouched. Desk agents' own paper results remain the only verified outcomes; real bot trades are not attributed to agents.

**Data-quality gating** (`DataQuality`). Candles that are stale, gapped, out of order, malformed or without volume make the desk skip that symbol for the pass (and abstain from advice), and the reason is shown on the Desk tab.

**Replay** (`DeskReplay`). Re-runs the desk over the last 1000 candles on a copy, faster than real time. It is in-sample (parameters were tuned on part of that history) and is labelled so.

**Desk tab, notifications, cloud backup.** The Desk tab shows regimes over time, every agent's verified equity curve, rules, capital weight, the paper-trade journal and replay. Promotions, activations, suspensions and demotions raise notifications, plus a daily report. When the backend is configured, state (not open trades) is backed up to the D1 table `desk_state` through `/api/desk-state`; the cloud copy replaces the local one only if it holds strictly more verified evidence (`DeskSync`).

## Sizing the lab to forex

- Stops and targets are sampled as multiples of the typical 5m candle range (ATR), measured on the design slice only.
  A target is never below twice the round-trip cost and a stop never inside it.
- Research uses about 6,000 candles (roughly three weeks), cached on the phone.
- The fee is Bitget's published taker rate for the tested contracts; slippage comes from the live book, never below 0.02%.
- The pass marks are unchanged, so an agent with no edge after costs stays UNPROVEN.
- While research runs, the desk gives live trades a neutral opinion instead of making them wait.
