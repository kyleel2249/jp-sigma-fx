> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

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
| Backtest and ranking | | `weekend-research.yml`, run manually from Actions (no automatic schedule) |

## Best strategies only
`backend/scripts/weekend-research.mjs` replays the strategy on FX contracts (90 days of Bitget history by default), with fees and
slippage, splits in-sample/out-of-sample, and keeps a strategy only if the out-of-sample result passes every gate
(trade counts, profit factor 1.3, expectancy 0.1R, drawdown). Only the best deployable strategy per
symbol is published to `POST /api/strategy/rankings`; the live scheduler benches the rest. Before the first ranking exists the
scheduler is not blocked. A ranking older than 14 days blocks live trading until a new one is published.

Gates are tunable with workflow env (`RESEARCH_MIN_TRADES`, `RESEARCH_MIN_OOS_PF`, ...).

## Backtest engine and sample coverage
The simulation and statistics are in `backend/functions/_lib/backtest-engine.js` (pure, deterministic, unit-tested in
`backend/test/backtest-engine.test.js`). The extraction reproduces the previous results exactly: the live gates behave as before
unless you opt in below.

A single 60/40 split with a handful of out-of-sample trades says little, so every run now also reports:

| Measure | What it shows |
|---|---|
| Walk-forward windows (`RESEARCH_FOLDS`, default 4) | Whether the edge holds in each part of the test period. A window with no trades counts as not positive. |
| Bootstrap interval (`RESEARCH_CONFIDENCE`, default 80%) | The plausible range of the out-of-sample net expectancy. With few trades it is wide; a range that includes zero means the edge is not proven. Seeded, so reruns match. |
| Coverage | Trades per 30 days, share of weeks with a trade, long/short split, sessions, largest win as a share of all gains. |
| Data quality | Missing bars and duplicates in the candle history. The normal weekend closure is not counted as missing. |
| Pooled result | All research symbols together, a larger sample than any one symbol. Reported only; never published. |

**Wider research universe.** Only `GBPUSDUSDT` may trade, so ranking it alone gave a very small sample. The research now also
covers the FX contracts the retest agents watch (`RESEARCH_SYMBOLS` overrides the list). Symbols that may not trade are
reported as research only and are never sent to the backend.

**Entry model.** `RESEARCH_ENTRY_MODEL=next_open` fills at the next bar's open instead of the signal price and skips trades
where the market opens through the stop or beyond the target. It is stricter and closer to live fills. Default: `signal`.

### Making the checks binding (opt-in)
The measures above change a verdict only for the check ids in `RESEARCH_ENFORCE_CHECKS` (comma separated, default none).
A failed enforced check adds `robustness_<id>` to the strategy's reasons and benches it.

| Check id | Passes when | Threshold variable (default) |
|---|---|---|
| `data_quality` | missing bars at or below | `RESEARCH_MAX_MISSING_SHARE` (0.02) |
| `trade_count` | total trades at least | `RESEARCH_RECOMMENDED_TRADES` (30) |
| `fold_consistency` | share of positive windows at least | `RESEARCH_MIN_POSITIVE_FOLD_SHARE` (0.5) |
| `confidence` | lower end of the interval is above zero | none |
| `coverage_spread` | share of weeks with a trade at least | `RESEARCH_MIN_ACTIVE_WEEK_SHARE` (0.4) |
| `concentration` | largest win share of gains at most | `RESEARCH_MAX_TOP_WIN_SHARE` (0.5) |

Enforcing checks can bench every strategy, and a benched strategy cannot trade live. Run the workflow with `publish` off first
and read the report. A typo in an id is listed at the bottom of the report and ignored.

Outputs: `report.md` (sections: Results, Sample coverage and robustness, Pooled) and `rankings.json` (adds `research` and
`pooled`; the published body keeps its original shape).

## Running it
The workflow is `.github/workflows/weekend-research.yml`. It is manual-only: automatic schedules are disabled. Run it from
Actions > Weekend research with `publish` off to preview the report without changing live behaviour.

## Publishing is opt-in

A run publishes the ranking (which benches any live strategy that did not pass) only when `publish` is ticked. The
repository variable `PUBLISH_RANKINGS_ON_SCHEDULE` applies only if a schedule is added back to the workflow.
Once a ranking has been published it blocks live trading after 14 days unless a newer one is published, so a manual
publish is needed to stay current. Every contract a retest agent can order
(EURUSDUSDT, GBPUSDUSDT, USDJPYUSDT) is published.


## Selected-pair scope

Set the repository variable `RESEARCH_SYMBOLS` to the exact comma-separated Bitget USDT contracts currently selected in the app before dispatching the workflow. The workflow now fails closed when this variable is missing or empty; it no longer expands to the default or agent watchlist. Do not include unselected pairs.
