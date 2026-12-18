> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Strategy validation and promotion

A department pair reaches Live only after every step below. Each step uses real candles and prices; nothing is simulated except fills.

1. **Defined conditions.** Each strategy is a fixed rule set. Its market regime (trending, ranging, volatile, low liquidity) is recorded for every trade it makes.
2. **Historical test.** `DeptBacktester` replays up to 10,000 1-minute (about 7 days) or 6,000 15-minute candles (about 62 days) with Bitget fees (0.06% a side), half the spread (0.01%) and slippage (0.02%) on every fill.
3. **Unseen data.** Trades are split by time: first 60% historical, next 20% validation, last 20% unseen. The last two are the "not chosen on" data. Fade rule: the unseen average must keep at least 40% of the historical average.
4. **Market regimes.** Results are grouped by regime. A regime is allowed only with 3+ trades, a positive net and profit factor of 1.1 or more. At least two profitable regimes are required for Live eligibility.
5. **Pass rules.** At least 30 combined validation-plus-unseen trades (the 40% fit-free portion of the chronological split), 3+ trades in each segment, overall and unseen profit factor at least 1.10, positive validation and unseen net results, at least two allowed regimes, and a compounded out-of-sample maximum drawdown no greater than 20%. The unseen average must retain at least 40% of the historical average after ordinary modeled transaction costs.
6. **Forward test.** At least 20 closed Demo trades on live prices, no capital at risk.
7. **Expected versus actual.** Forward average per trade is compared with the expectation from step 3 at a one-sided 95% limit. Below it, or not profitable, counts as diverging.
8. **Promotion.** Live always requires a validation under 3 days old that passed, at least 20 post-validation closed Demo trades that remain on-track, and the current regime among the allowed ones. The server additionally requires at least 30 independent OOS trades, OOS PF at least 1.10 after ordinary modeled costs, drawdown at most 20%, two profitable regimes, Critic score at least 80, recomputed metrics, an owner approval row and no permanent rejection. The evidence-family ballot is checked on every Live order.

The backtest runs after each session (council) and at least daily while Live is on. Results appear under each pair on the Departments screen.

## Pair-specific validation and promotion safeguards
- GBPUSD and EURUSD use the same canonical Live thresholds above; no pair-specific lower sample or profit-factor threshold can grant Live eligibility.
- USDBRL is tested independently with both the existing H4/H1/M5 breakout-retest model and the regime-aware router. The router uses a conservative 0.40% round-trip research cost assumption because archived historical Bitget spread/fee snapshots are not available; this is not a claim about current venue costs.
- USDBRL retest evidence (`UsdBrlRetest`) is added to both USDBRL replays: a cost ladder at 0.18%, 0.40%, 0.60% and 0.80% round trip with the break-even cost, four chronological time slices, a bootstrap range for the average trade, reshuffled-order drawdown, probabilistic Sharpe, and a verdict (`DATA_UNAVAILABLE`, `INSUFFICIENT_SAMPLE`, `FAILS_RETEST` or `PASSES_RETEST_REQUIRES_FORWARD_TEST`; 30 trades minimum). Entries are limited to a 13:31-20:58 UTC weekday window taken from the Bitget catalogue trade time. When the CFD feed returns no candles, the same market is tested on the public `USDBRLUSDT` perpetual history and the source is named in the report. A passing retest never promotes a strategy; the Demo forward sample is still required. Bitget's `USDBRL.s` CFD listing had no tick size or tick value at the last probe, so the backend marks it not tradable; the retest is research only.
- Regime candidates are separated: trend continuation for trending markets, mean reversion for ranges, volume-confirmed breakout for volatility expansion. Low-liquidity and unknown regimes are always no-trade states.
- USDJPY Bot Pulse requires trend alignment, a closed eight-bar breakout, relative volume expansion and RSI confirmation. USDJPY mean reversion is restricted to a ranging regime and requires statistical extension, RSI exhaustion and a reversal close.
- Forward promotion counts only closed Demo outcomes timestamped at or after the validation run. At least 20 such trades must be on-track; fewer trades remain pending and cannot satisfy the Live promotion gate.
- Scalping and Day Trading journals are persisted independently under `departments/scalping_journal.tsv` and `departments/day_trading_journal.tsv`; the legacy combined journal is retained as a compatibility view and migrated on first launch.
- Live accounting does not overwrite journal P&L with fee-incomplete provisional fill totals. The dashboard reports pending fee reconciliation until the exchange supplies complete fee detail.
## History and coverage
- Every backtest (Department, Strategy Lab, Trade Council, daily validation) reads the same history through `BacktestData`:
  the 1000 newest candles, then older pages of 200 from Bitget's history endpoint. Downloads are saved on the phone, so
  later runs ask only for new candles. If current candles cannot be read, the pair is skipped.
- A venue may keep less history than requested. The report's **Coverage** line shows what was actually tested.
- Each report also shows profitable time slices (of 5), a 90% range for the average trade and, when the sample is small,
  the number of trades needed. These are information only; the pass rules are unchanged.
- Risk lines (information only): the drawdown of the running total when the same trades are reshuffled 2,000 times
  (typical and 1-in-20 bad case, plus the share of reshuffles ending in profit), and the probabilistic Sharpe ratio: the
  chance the true average per trade is positive, allowing for sample size, skew and fat tails.
- Pooled lines add a selection check: with several pairs tested, the best pair's Sharpe ratio is compared with what the
  best of that many unrelated pairs would show by luck (deflated Sharpe ratio).
- The Forex multi-timeframe backtest (Departments > Backtest) uses up to 6,000 5-minute candles per pair, London and New
  York entries, a 0.18% round-trip cost and no news blackout.

Limits: scalping history has no order book or tape, so its figures are indicative.
