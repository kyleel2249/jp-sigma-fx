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
