# Strategy validation and promotion

A department pair reaches Live only after every step below. Each step uses real candles and prices; nothing is simulated except fills.

1. **Defined conditions.** Each strategy is a fixed rule set. Its market regime (trending, ranging, volatile, low liquidity) is recorded for every trade it makes.
2. **Historical test.** `DeptBacktester` replays up to 10,000 1-minute (about 7 days) or 6,000 15-minute candles (about 62 days) with Bitget fees (0.06% a side), half the spread (0.01%) and slippage (0.02%) on every fill.
3. **Unseen data.** Trades are split by time: first 60% historical, next 20% validation, last 20% unseen. The last two are the "not chosen on" data. Fade rule: the unseen average must keep at least 40% of the historical average.
4. **Market regimes.** Results are grouped by regime. A regime is allowed only with 3+ trades, a positive net and profit factor of 1.1 or more.
5. **Pass rules.** 15+ trades overall, 3+ per period, 8+ on unseen data, profit factor 1.15+, validation and unseen periods profitable, at least one allowed regime.
6. **Forward test.** Demo trades on live prices, no capital at risk (at least 20).
7. **Expected versus actual.** Forward average per trade is compared with the expectation from step 3 at a one-sided 95% limit. Below it, or not profitable, counts as diverging.
8. **Promotion.** With promotion required, Live needs: the existing Demo promotion gate, a validation under 3 days old that passed, forward results not diverging, and the current regime among the allowed ones.

The backtest runs after each session (council) and at least daily while Live is on. Results appear under each pair on the Departments screen.

## History and coverage
- Every backtest (Department, Strategy Lab, Trade Council, daily validation) reads the same history through `BacktestData`:
  the 1000 newest candles, then older pages of 200 from Bitget's history endpoint. Downloads are saved on the phone, so
  later runs ask only for new candles. If current candles cannot be read, the pair is skipped.
- A venue may keep less history than requested. The report's **Coverage** line shows what was actually tested.
- Each report also shows profitable time slices (of 5), a 90% range for the average trade and, when the sample is small,
  the number of trades needed. These are information only; the pass rules are unchanged.
- The Forex multi-timeframe backtest (Departments > Backtest) uses up to 6,000 5-minute candles per pair, London and New
  York entries, a 0.18% round-trip cost and no news blackout.

Limits: scalping history has no order book or tape, so its figures are indicative.
