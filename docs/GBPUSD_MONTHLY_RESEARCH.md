# GBP/USD monthly research

**Data:** `app/src/main/resources/history/gbpusd_monthly_avg.csv`, January 1971 to November 2026. It matches the US Federal
Reserve series EXUSUK (monthly averages of daily noon New York rates) on the values spot-checked. It is not GBPUSDT.
The latest month may be revised by the source.

**Use:** long-term context, research backtest, walk-forward, forward test and a one-month average forecast
(`research/MonthlyResearch.kt`). It adds one line to the Strategy Lab market view and PDF for GBPUSD symbols.
It never places, approves or blocks an order.

**Not possible with it:** the app's 1m/5m/15m strategies, stops, targets, spreads or fills (no OHLC, no intraday).

**Timing rule:** a position for the change from month i to i+1 uses data only to month i-1. Averaging creates a false
trend effect: one-month momentum shows about +6.6% a year without this gap and is slightly negative with it.

**Results at November 2026** (0.09% per unit of position change, interest carry not modelled):
walk-forward -0.01% a year (90% range -2.35% to +2.36%); best rule with hindsight 1.38% a year, Sharpe 0.17.
No tradable edge was found.

**Forward test:** the rule is frozen at 2026-11. Append new `yyyy-MM,value` rows and release; a result shows after 12 months.
