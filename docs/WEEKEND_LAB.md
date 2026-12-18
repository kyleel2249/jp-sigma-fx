> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Weekend lab: backtesting and forward testing

The workflow is `.github/workflows/weekend-lab.yml`. It is manual-only (the automatic schedule is disabled): run it from Actions > Weekend backtest and forward test.

**Research only.** It places no orders, uses no exchange credentials (public Bitget candles), and publishes nothing to the backend. It therefore cannot bench, enable, disable or retune any live strategy, and Live trading stays exactly as configured.

## What runs

1. `backend/scripts/weekend-research.mjs` (existing): backtest and walk-forward of the live breakout/retest strategy. Ranking publish stays off in this workflow.
2. `backend/scripts/weekend-lab.mjs` (new), once per fill profile:
   - **Demo profile**: paper fills at the signal price with the base costs.
   - **Live profile**: fills at the next bar open with slippage x1.5.
   These are models of each mode's fills, not recorded fills.
   - Research sweep of `minRewardRisk` and `retestToleranceAtr` around the live strategy (`LAB_SWEEP_REWARD_RISK`, `LAB_SWEEP_RETEST_TOLERANCE_ATR`; set empty to disable).
   - Walk-forward folds, bootstrap interval (and one adjusted for the number of settings tried), parameter stability, Monte Carlo drawdown, capped fractional-Kelly risk figure.
3. **Forward test**: rules and expected edge are frozen into a snapshot, and only trades after an entry's first freeze count. Trades are kept in a ledger across runs, so the sample grows while the rules (strategy code, simulator, costs and settings) are unchanged; a change starts it again. Each entry is `holding`, `degrading`, `failing` or `insufficient` (fewer than `LAB_FORWARD_MIN_TRADES`, default 5). A new snapshot is frozen when the last is at least `LAB_FREEZE_EVERY_DAYS` (default 6) old, or when the run is started with `force_freeze` ticked.

State is kept between runs by the Actions cache (`backend/lab-state`). If the cache is evicted, the next run freezes a fresh snapshot and the ledger restarts.

## Output

The run summary, the `weekend-lab-reports` artifact (`report.md`, `lab.json`, `summary.txt`), and an optional Telegram message when `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` secrets exist.

## Using the results

Promotion candidates are suggestions. Changing live parameters is a deliberate code change that you review. Several settings are tried per symbol, so the best one looks better than it is; the adjusted interval and the forward verdicts are the checks against that. Few trades means weak evidence, and past results do not guarantee future profit.

## Tests

`backend/test/research-lab.test.js` covers the pure helpers and runs in the backend CI job.
