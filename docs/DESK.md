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

## Status

Implemented and unit tested: all of the above. **Not yet connected** to order execution, the UI, or on-device storage
(`DeskCodec` provides the text format). Hooking `scan` into the auto-trade loop and `record` into the closed-trade path is the next step.
