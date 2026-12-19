import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFxBreakRetest, RETEST_DEFAULTS, RETEST_DATA_REQUIREMENTS, signalBarLag } from '../functions/_lib/fx-break-retest.js';
import { SIM_DEFAULTS } from '../functions/_lib/backtest-engine.js';

const M15 = 900_000;
const H1 = 3_600_000;

// Gently oscillating, internally consistent candles that end at `endT` (the open time of the newest bar).
const series = (count, step, endT) => Array.from({ length: count }, (_, k) => {
  const p = 1.1 + ((k % 7) - 3) * 0.0002;
  const o = p, c = p + 0.00005;
  return { t: endT - (count - 1 - k) * step, o, h: c + 0.0001, l: o - 0.0001, c, v: 10 };
});

test('data requirements are derived from the strategy defaults', () => {
  const need = RETEST_DATA_REQUIREMENTS;
  assert.equal(need.minBars15m, RETEST_DEFAULTS.replayBars + RETEST_DEFAULTS.zoneLookback + RETEST_DEFAULTS.impulseLookback + 1);
  assert.equal(need.minBars1h, RETEST_DEFAULTS.emaSlow + Math.ceil(RETEST_DEFAULTS.replayBars * M15 / H1) + 2);
  assert.ok(Object.isFrozen(need));
});

test('the live scan window is at least what the strategy needs and equals what the backtest feeds it', () => {
  const need = RETEST_DATA_REQUIREMENTS;
  assert.ok(need.fetchBars15m >= need.minBars15m);
  assert.ok(need.fetchBars1h >= need.minBars1h);
  // backtest-engine.js slices the last 260 15m bars and 400 1H bars for every evaluation.
  assert.equal(need.fetchBars15m, 260);
  assert.equal(need.fetchBars1h, 400);
  // The simulation only starts evaluating once the slow EMA is warm.
  assert.ok(SIM_DEFAULTS.minH1Index >= RETEST_DEFAULTS.emaSlow);
  assert.ok(SIM_DEFAULTS.minM15Index >= RETEST_DEFAULTS.zoneLookback + RETEST_DEFAULTS.impulseLookback);
});

test('the engine runs on the minimum history and refuses less hourly history', () => {
  const need = RETEST_DATA_REQUIREMENTS;
  const end15 = Date.UTC(2026, 11, 16, 9, 45);
  const end1h = Date.UTC(2026, 11, 16, 9, 0);
  const enough = evaluateFxBreakRetest({ symbol: 'TESTUSDT', candles15m: series(need.minBars15m, M15, end15), candles1h: series(need.minBars1h, H1, end1h) });
  assert.equal(enough.ok, true);
  assert.notEqual(enough.reason, 'insufficient_history');
  assert.notEqual(enough.reason, 'invalid_or_unsorted_candles');
  const thin = evaluateFxBreakRetest({ symbol: 'TESTUSDT', candles15m: series(need.minBars15m, M15, end15), candles1h: series(RETEST_DEFAULTS.emaSlow, H1, end1h) });
  assert.equal(thin.decision, 'NO_TRADE');
  assert.equal(thin.reason, 'insufficient_history');
});

test('signalBarLag counts whole bars closed since the signal bar closed', () => {
  const bar = Date.UTC(2026, 11, 16, 9, 45); // closes at 10:00
  const close = bar + M15;
  assert.equal(signalBarLag(close + 10 * 60_000, bar), 0);
  assert.equal(signalBarLag(close + M15, bar), 1);
  assert.equal(signalBarLag(close + 29 * 60_000, bar), 1);
  assert.equal(signalBarLag(close + 30 * 60_000, bar), 2);
  assert.equal(signalBarLag(close - 60_000, bar), 0);
  assert.ok(signalBarLag(close + 30 * 60_000, bar) > RETEST_DATA_REQUIREMENTS.maxSignalBarLag);
  assert.ok(signalBarLag(close + 29 * 60_000, bar) <= RETEST_DATA_REQUIREMENTS.maxSignalBarLag);
});

// The Android app places the orders and cannot import the JS constants, so its copy is checked against them here:
// the app must judge a feed by the history and freshness the strategy was backtested on.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const kotlinConst = (source, name) => {
  const hit = new RegExp(`const val ${name}\\s*=\\s*([A-Z_0-9+ ]+)`).exec(source);
  assert.ok(hit, `${name} is missing from RetestDataRequirements.kt`);
  const expr = hit[1].trim();
  return expr.split('+').map((part) => {
    const token = part.trim();
    return /^\d+$/.test(token) ? Number(token) : kotlinConst(source, token);
  }).reduce((a, b) => a + b, 0);
};
const appFile = (rel) => readFileSync(fileURLToPath(new URL(`../../app/src/main/java/com/scalper/bot/${rel}`, import.meta.url)), 'utf8');

test('the app\'s data requirements equal the server\'s, so orders are decided on the history that was backtested', () => {
  const kt = appFile('data/RetestDataRequirements.kt');
  const need = RETEST_DATA_REQUIREMENTS;
  assert.equal(kotlinConst(kt, 'MIN_BARS_15M'), need.minBars15m);
  assert.equal(kotlinConst(kt, 'MIN_BARS_1H'), need.minBars1h);
  assert.equal(kotlinConst(kt, 'FETCH_BARS_15M'), need.fetchBars15m);
  assert.equal(kotlinConst(kt, 'FETCH_BARS_1H'), need.fetchBars1h);
  assert.equal(kotlinConst(kt, 'MAX_SIGNAL_BAR_LAG'), need.maxSignalBarLag);
  // FeedValidator calls a feed stale once its newest bar opened more than (maxStaleBars + 1) bars ago; a signal one bar late is still usable.
  assert.equal(kotlinConst(kt, 'MAX_STALE_BARS_15M'), need.maxSignalBarLag + 1);
});

test('the live and research paths use the same GBPUSD MTF H1/M5 candle history', () => {
  const controller = appFile('trading/AutoTradeController.kt');
  assert.match(controller, /forexKlines\(symbol, "1h", 420\)/);
  assert.match(controller, /forexKlines\(symbol, "5m", 300\)/);
  assert.match(controller, /ForexMultiTimeframeBreakRetest\.evaluateFromH1/);
  const backtester = appFile('trading/ForexBacktester.kt');
  assert.match(backtester, /ForexMultiTimeframeBreakRetest\.evaluateFromH1/);
  const lab = appFile('lab/StrategyLab.kt');
  assert.match(lab, /BacktestData\.forex\(symbol, "1h", ForexBacktester\.H1_WINDOW\)/);
  assert.match(lab, /BacktestData\.forex\(symbol, "5m"/);
  assert.match(lab, /ForexBacktester\.run\(symbol, h1, m5, sessionsOnly = true\)/);
});
