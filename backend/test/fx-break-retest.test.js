import test from 'node:test';
import assert from 'node:assert/strict';
import { FX_RETEST_AGENTS, evaluateFxBreakRetest } from '../functions/_lib/fx-break-retest.js';

const M15 = 900000, H1 = 3600000, START = 300 * H1;
const series = (rows, from, step) => rows.map(([o, h, l, c], i) => ({ t: from + i * step, o, h, l, c, v: 100 }));
const flip = ([o, h, l, c]) => [200 - o, 200 - l, 200 - h, 200 - c];
const hourly = (dir) => series(Array.from({ length: 300 }, (_, i) => {
  const p = 40 + i * 0.2;
  const row = [p, p + 0.3, p - 0.3, p + 0.1];
  return dir > 0 ? row : flip(row);
}), 0, H1);
// 20 quiet bars, a 12-bar impulse, a 12-bar zone [105.6, 106.4], then the tail. Same scenarios as the Kotlin tests.
const bars = (dir, ...tail) => {
  const rows = [];
  for (let i = 0; i < 20; i++) rows.push([100, 100.3, 99.7, 100]);
  for (let i = 0; i < 12; i++) { const o = 100 + i * 0.5; rows.push([o, o + 0.6, o - 0.1, o + 0.5]); }
  for (let i = 0; i < 12; i++) rows.push([106, 106.4, 105.6, 106]);
  rows.push(...tail);
  return series(dir > 0 ? rows : rows.map(flip), START, M15);
};
const breakout = [106.1, 107.3, 106.0, 107.2];
const drift = [107.2, 107.3, 106.8, 106.9];
const rejection = [106.7, 107.1, 106.3, 107.0];
const run = (m15, h1) => evaluateFxBreakRetest({ symbol: 'EURUSDUSDT', candles15m: m15, candles1h: h1 });

test('only forex agents are registered', () => {
  assert.deepEqual(FX_RETEST_AGENTS.map(x => x.symbol), ['EURUSD', 'GBPUSD', 'USDJPY', 'USDBRL']);
  assert.deepEqual(FX_RETEST_AGENTS.map(x => x.contract), ['EURUSDUSDT', 'GBPUSDUSDT', 'USDJPYUSDT', 'USDBRLUSDT']);
});

test('long enters only after breakout, retest and rejection', () => {
  assert.equal(run(bars(1, breakout), hourly(1)).decision, 'WAIT_RETEST');
  const r = run(bars(1, breakout, drift, rejection), hourly(1));
  assert.equal(r.decision, 'BUY');
  assert.ok(r.stopLoss < r.zone.high && r.takeProfit > r.entry);
});

test('short mirrors long', () => {
  const r = run(bars(-1, breakout, drift, rejection), hourly(-1));
  assert.equal(r.decision, 'SELL');
  assert.ok(r.stopLoss > r.zone.low && r.takeProfit < r.entry);
});

test('wick beyond a zone without a close beyond it is not a breakout', () => {
  assert.equal(run(bars(1, [106.1, 108.0, 106.0, 106.2]), hourly(1)).reason, 'no_confirmed_breakout');
});

test('deep return into the range invalidates the setup', () => {
  const r = run(bars(1, breakout, [107.2, 107.2, 105.8, 106.9]), hourly(1));
  assert.equal(r.reason, 'retest_penetrated_too_deep_into_original_range');
});

test('the 1h trend must agree and an old trigger is not re-entered', () => {
  assert.equal(run(bars(1, breakout, drift, rejection), hourly(-1)).decision, 'NO_TRADE');
  assert.equal(run(bars(1, breakout, drift, rejection, drift), hourly(1)).decision, 'NO_TRADE');
});

test('malformed candles and short history fail closed', () => {
  assert.equal(run([{ t: 1, o: 1, h: 0, l: 2, c: 1, v: 0 }], hourly(1)).reason, 'invalid_or_unsorted_candles');
  assert.equal(run(bars(1), hourly(1).slice(0, 30)).reason, 'insufficient_history');
});

test('continuation defaults still require a close breakout, aligned H1 trend and retest rejection', () => {
  const result = run(bars(1, breakout, drift, rejection), hourly(1));
  assert.equal(result.decision, 'BUY');
  assert.equal(result.reason, 'breakout_retest_rejection_confirmed');
});
