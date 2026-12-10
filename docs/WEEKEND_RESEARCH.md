# Weekday trading, weekend research

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).

The app enforces the same window itself, because orders sent from the phone do not pass through the server.

Saturday and Sunday (UTC, the same as Ghana time) are for strategy and trade review, repositioning, backtesting and forward
testing. Live trading runs Monday 00:00 to Friday 23:59 UTC with only the best-ranked strategies.

| | Weekdays | Weekends |
|---|---|---|
| Live entries (server `/api/orders`, app/device orders) | allowed | refused (`weekend_research_window`) |
| Gold scheduler | Live, only if the strategy is in the latest ranking | isolated Demo: the forward test |
| Demo / paper orders | allowed | allowed |
| Open-position protection (stops, guardian) | active | active |
| Backtest and ranking | | `weekend-research.yml`, Saturday 06:00 and Sunday 12:00 UTC |

## Best strategies only
`backend/scripts/weekend-research.mjs` replays the strategy on XAUT, SOL and SOPH (90 days of Bitget history), with fees and
slippage, splits in-sample/out-of-sample, and keeps a strategy only if the out-of-sample result passes every gate
(trade counts, profit factor 1.3, expectancy 0.1R, profitable at double costs, drawdown). Only the best deployable strategy per
symbol is published to `POST /api/strategy/rankings`; the live scheduler benches the rest. Before the first ranking exists the
scheduler is not blocked. A ranking older than 14 days blocks live trading until a new one is published.

Gates are tunable with workflow env (`RESEARCH_MIN_TRADES`, `RESEARCH_MIN_OOS_PF`, ...).

## Enabling the schedule
The automation token used to push this change cannot create files under `.github/workflows`. Copy
`docs/weekend-research.workflow.yml` to `.github/workflows/weekend-research.yml` once. Then run it by hand from
Actions > Weekend research with `publish` off to preview the report without changing live behaviour.
