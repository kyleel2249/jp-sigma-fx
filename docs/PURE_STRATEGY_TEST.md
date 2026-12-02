# Pure Strategy Test (Demo only)

Measures what the strategies and indicators do on their own. It is **on by default** in Demo and cannot act in Live.

Use: Trade tab, Demo account, "Pure Strategy Test" card, then switch Auto on. Change the switch or reset only while Auto is off and no position is open.

## Deactivated while on
- Demo risk gateway: capital cap, leverage cap, stop-loss cap, reward-to-risk floor, weekend and daily-loss limits.
- Agent cycle gates, session AMD wait/veto, order-flow veto, multi-timeframe gate, strategy alignment filter, target planner, confidence sizing.

## What decides a trade
`StrategyIndicatorLibrary` consensus on 5m candles (session AMD and order book count as votes). Eight pairs are checked per pass, walking the whole ranked universe.

## Still applied
- Configured take-profit and stop-loss, plus the trailing stop.
- Capital cannot exceed remaining Demo equity; the test ends below 1 USDT.
- Liquidation when the adverse move consumes the margin; loss never exceeds margin.
- Estimated taker fee 0.055% per side. Slippage and funding are not modelled, so real results would likely be worse.
- One open Demo position at a time. A manually engaged kill switch is still honoured.

## Live
Unchanged: `liveRiskGuard`, `SafetyGate`, order ledger and every veto remain.
