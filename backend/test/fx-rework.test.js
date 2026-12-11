import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReworkGrid, selectInSample, holdoutVerdict, splitTime, REWORK_AXES } from '../functions/_lib/fx-rework.js';
import { RETEST_DEFAULTS } from '../functions/_lib/fx-break-retest.js';

const trade = (t, gross, costR = 0.1) => ({ t, gross, costR });
const many = (n, win, loss, every = 3) => Array.from({ length: n }, (_, i) => trade(i, i % every === 0 ? loss : win));

test('the grid covers every combination and starts with the unchanged live defaults', () => {
  const grid = buildReworkGrid();
  const expected = Object.values(REWORK_AXES).reduce((a, v) => a * v.length, 1);
  assert.equal(grid.length, expected);
  assert.equal(new Set(grid.map((g) => g.id)).size, expected);
  assert.equal(grid.filter((g) => g.base).length, 1);
  assert.equal(grid[0].base, true);
  for (const k of Object.keys(REWORK_AXES)) assert.equal(grid[0].config[k], RETEST_DEFAULTS[k]);
});

test('selection needs enough pooled trades and a profit at double costs, then takes the best score', () => {
  const rows = [
    { id: 'few', config: {}, trades: many(10, 2, -1) },
    { id: 'costly', config: {}, trades: many(40, 0.15, -0.5, 2) },
    { id: 'ok', config: {}, trades: many(40, 1.2, -1) },
    { id: 'best', config: {}, trades: many(40, 2, -1) },
  ];
  assert.equal(selectInSample(rows).id, 'best');
  assert.equal(selectInSample(rows.slice(0, 2)), null);
});

test('holdout verdicts: no trades, thin sample, failing and passing', () => {
  assert.equal(holdoutVerdict([]).verdict, 'NO_TRADES');
  assert.equal(holdoutVerdict(many(5, 2, -1)).verdict, 'INSUFFICIENT_SAMPLE');
  const losing = holdoutVerdict(many(40, 0.5, -1, 2));
  assert.equal(losing.verdict, 'FAILS_HOLDOUT');
  assert.ok(losing.reasons.includes('expectancy_not_positive'));
  const good = holdoutVerdict(many(60, 2, -1));
  assert.equal(good.verdict, 'PASSES_HOLDOUT_REQUIRES_FORWARD_TEST');
  assert.ok(good.interval.lower > 0);
});

test('profit that double costs erase fails even when the average is positive', () => {
  const thin = Array.from({ length: 40 }, (_, i) => trade(i, i % 2 ? 0.7 : -0.3, 0.3)); // net +0.2, at 2x -0.1
  const v = holdoutVerdict(thin);
  assert.equal(v.verdict, 'FAILS_HOLDOUT');
  assert.ok(v.reasons.includes('not_profitable_at_double_costs'));
});

test('the split gives the first share to selection', () => {
  assert.equal(splitTime(0, 100, 0.6), 60);
});
