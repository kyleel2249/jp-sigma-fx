# Weekend lab: automatic backtesting and forward testing

Runs every Saturday and Sunday (05:17 UTC) from `.github/workflows/weekend-lab.yml`, and on demand from the Actions tab.

**Research only.** It places no orders, uses no exchange credentials (public Bitget candles), and publishes nothing to the backend. It therefore cannot bench, enable, disable or retune any live strategy, and Live trading stays exactly as configured.

## What runs

1. `backend/scripts/weekend-research.mjs` (existing): backtest and walk-forward of the live breakout/retest strategy. Ranking publish stays off.
2. `backend/scripts/weekend-lab.mjs` (new), once per fill profile:
   - **Demo profile**: paper fills at the signal price with the base costs.
   - **Live profile**: fills at the next bar open with slippage x1.5.
   These are models of each mode's fills, not recorded fills.
   - Research sweep of `minRewardRisk` and `retestToleranceAtr` around the live strategy (`LAB_SWEEP_REWARD_RISK`, `LAB_SWEEP_RETEST_TOLERANCE_ATR`; set empty to disable).
   - Walk-forward folds, bootstrap interval (and one adjusted for the number of settings tried), parameter stability, Monte Carlo drawdown, capped fractional-Kelly risk figure.
3. **Forward test**: the rules and expected edge are frozen into a snapshot. On later runs only trades after the freeze time count, and each entry is classified `holding`, `degrading`, `failing` or `insufficient` (fewer than `LAB_FORWARD_MIN_TRADES`, default 5). A new snapshot is frozen when the last is at least `LAB_FREEZE_EVERY_DAYS` (default 6) old, so Saturday freezes and Sunday evaluates.

State is kept between runs by the Actions cache (`backend/lab-state`). If the cache is evicted, the next run freezes a fresh snapshot and forward results restart.

## Output

The run summary, the `weekend-lab-reports` artifact (`report.md`, `lab.json`, `summary.txt`), and an optional Telegram message when `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` secrets exist.

## Using the results

Promotion candidates are suggestions. Changing live parameters is a deliberate code change that you review. Several settings are tried per symbol, so the best one looks better than it is; the adjusted interval and the forward verdicts are the checks against that. Few trades means weak evidence, and past results do not guarantee future profit.

## Tests

`backend/test/research-lab.test.js` covers the pure helpers and runs in the backend CI job. The scripts and workflow were not executed when written; the first scheduled or manual run is their first real test.
