# Strategy data requirements

One place that says what data the live scan, the research jobs and the analysis need so they all describe the same strategy. The numbers are code, not prose: `RETEST_DATA_REQUIREMENTS` in `backend/functions/_lib/fx-break-retest.js`, derived from `RETEST_DEFAULTS` and covered by `backend/test/data-requirements.test.js`.

| Requirement | Value | Why |
|---|---|---|
| Series | closed 15m and closed 1H candles, ascending, no duplicates, `v >= 0` | The engine replays closed bars only and never trades a forming bar. |
| Minimum 15m bars | 145 | The full 120-bar replay plus the 12-bar zone and 12-bar impulse look-back before its first bar. |
| Minimum 1H bars | 232 | The 200-period EMA must be warm at the first replayed 15m bar (30 hours of replay), plus margin. |
| Window requested by the live scan | 260 x 15m, 400 x 1H | The same windows `backtest-engine.js` feeds the engine on every simulated bar, so live decisions see the history the backtest saw. |
| Newest bar | the newest closed 15m bar | A signal fires only on the last bar of the series. |
| Signal age | at most 1 further closed bar | Past that, the entry price (the signal bar's close) is stale and the signal is not journalled (`stale_signal_bar`). |

## Where each rule is enforced
- **Live scan** (`POST /api/strategy/fx-scan`): requests and validates the windows above; a response with less history is `insufficient_completed_market_history`, a feed older than the live freshness limit is `feed_rejected:stale_feed`, and a signal whose bar is more than one bar old is reported as `NO_TRADE` / `stale_signal_bar`. These are data problems, reported as such, never as "no opportunity".
- **Backtests** (`weekend-research.mjs`, `weekend-lab.mjs`): fresh download every run, newest candle within `RESEARCH_MAX_STALE_BARS` (default 4) bars, at least 3,000 x 15m and 400 x 1H bars. See `FX_DATA_GOVERNANCE.md`.
- **Android order paths** (`AutoTradeController.readRetest`, `FxRetestCfdEngine.scanPair`, `FxRepository`): read their candles through `RetestDataRequirements.kt`, which mirrors the table above. They previously accepted 40 x 15m and 201 x 1H bars (a barely seeded 200-period EMA) and a signal feed up to four bars old; they now need 145 x 15m and 232 x 1H, request 260 x 15m and 400 x 1H, and treat a 15m feed whose newest closed bar is more than one bar late as `stale_feed`. A data problem is reported as `DATA UNAVAILABLE`, never as "no opportunity". `backend/test/data-requirements.test.js` fails if the Kotlin numbers drift from `RETEST_DATA_REQUIREMENTS`, or if an order path goes back to a private minimum.
- **Orders**: otherwise unchanged. Live entries still require fresh data (`REQUIRE_FRESH_DATA_FOR_TRADING`, `DATA_MAX_AGE_SECONDS`), the news window, spread and portfolio-risk checks.

## Known limits
- The server scan is observation-only: it journals signals and places no order. Orders are placed by the Android app, which has its own copy of the strategy (`FxBreakoutRetest.kt`). The Kotlin tests (`RetestDataRequirementsTest`, `FxRepositoryTest`) run in the Android CI job; the drift guard above runs with the backend tests.
- The hourly feed keeps the default tolerance of three late bars: the trend only reads closed hours, so a late hourly bar delays the trend by an hour rather than pricing an entry on an old bar.
- Research runs on Bitget USDT-futures contracts (the retest agents plus `TRADING_SYMBOLS`). A pair selected in the app for trading but outside that list has no backtest or forward-test record until it is added to `RESEARCH_SYMBOLS`.
- Backtests model costs and fills; they are a filter, not a forecast, and cannot promise profit.
