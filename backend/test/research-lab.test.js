import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFILES, costFactor, scaleCosts, netResults, monteCarloRisk, fractionalKelly, parseNumberList, buildGrid,
  parameterStability, adjustedConfidence, forwardEvaluate, makeSnapshot, validateState, shouldRefreeze,
} from '../functions/_lib/research-lab.js';

const DAY = 86_400_000;
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('a unit slippage multiple leaves costs unchanged and live costs scale with the slippage multiple', () => {
  const costs = { feePctPerSide: 0.06, slippagePctPerSide: 0.02 };
  assert.equal(costFactor({ slippageMultiple: 1 }, costs), 1);
  assert.ok(near(costFactor(PROFILES.live, costs), 1.125));
  const trades = [{ gross: 1, costR: 0.1 }];
  assert.equal(scaleCosts(trades, 1), trades);
  assert.ok(near(scaleCosts(trades, 2)[0].costR, 0.2));
  assert.ok(near(netResults(trades)[0], 0.9));
});

test('monteCarloRisk needs enough trades and is reproducible', () => {
  assert.equal(monteCarloRisk([1, -1]), null);
  const sample = [1, -1, 1, -1, 1, -1];
  assert.deepEqual(monteCarloRisk(sample, { iterations: 300 }), monteCarloRisk(sample, { iterations: 300 }));
  const allWins = monteCarloRisk([1, 1, 1, 1, 1], { iterations: 200 });
  assert.equal(allWins.drawdownR.p99, 0);
  assert.equal(allWins.finalR.p5, 5);
  assert.equal(allWins.probLoss, 0);
});

test('fractionalKelly is capped, zero without an edge, and null without both wins and losses', () => {
  const edge = fractionalKelly([2, -1, 2, -1, 2, -1]);
  assert.ok(near(edge.kelly, 0.25));
  assert.equal(edge.suggestedRiskFraction, 0.02);
  assert.equal(fractionalKelly([1, -1, -1, -1, -1]).suggestedRiskFraction, 0);
  assert.equal(fractionalKelly([1, 1, 1]), null);
});

test('buildGrid keeps the live strategy first and adds every combination', () => {
  assert.deepEqual(parseNumberList('2, 3, x, -1, 0.25'), [2, 3, 0.25]);
  const grid = buildGrid({ minRewardRisk: [2, 3], retestToleranceAtr: [0.25, 0.4] });
  assert.equal(grid.length, 5);
  assert.equal(grid[0].id, 'FOREX:MTF_BREAK_RETEST');
  assert.equal(grid[0].base, true);
  assert.equal(new Set(grid.map((g) => g.id)).size, 5);
  const last = grid.find((g) => g.id === 'sweep-rr3-tol0.4');
  assert.deepEqual(last.config, { minRewardRisk: 3, retestToleranceAtr: 0.4 });
  assert.equal(buildGrid({}).length, 1);
});

test('parameterStability compares a setting with its one-step neighbours', () => {
  const map = parameterStability([
    { id: 'base', params: {}, expectancyR: 0.2 },
    { id: 'A', params: { rr: 2, tol: 0.25 }, expectancyR: 0.3 },
    { id: 'B', params: { rr: 3, tol: 0.25 }, expectancyR: 0.2 },
    { id: 'C', params: { rr: 2, tol: 0.4 }, expectancyR: -0.1 },
    { id: 'D', params: { rr: 3, tol: 0.4 }, expectancyR: 0.1 },
  ]);
  assert.equal(map.get('base').stable, null);
  assert.equal(map.get('A').neighbours, 2);
  assert.ok(near(map.get('A').neighbourMeanExpectancyR, 0.05));
  assert.equal(map.get('A').stable, true);
  assert.equal(map.get('C').stable, false);
});

test('adjustedConfidence tightens with the number of settings tried', () => {
  assert.ok(near(adjustedConfidence(1, 0.8), 0.8));
  assert.ok(near(adjustedConfidence(5, 0.8), 0.96));
});

test('forwardEvaluate keeps strategy performance statuses separate from market conditions', () => {
  const mk = (t, gross, costR = 0.1) => ({ t, gross, costR });
  const before = mk(50, 5);
  const expected = { expectancyR: 0.4 };
  assert.equal(forwardEvaluate({ trades: [before, mk(150, 1), mk(160, 1)], frozenAt: 100, expected }).performanceStatus, 'UNPROVEN');
  const earlyPositive = Array.from({ length: 6 }, (_, i) => mk(150 + i, 0.6));
  const promising = forwardEvaluate({ trades: [before, ...earlyPositive], frozenAt: 100, expected });
  assert.equal(promising.performanceStatus, 'PROMISING');
  assert.equal(promising.forward.trades, 6);
  const weak = Array.from({ length: 6 }, (_, i) => mk(150 + i, 0.2));
  assert.equal(forwardEvaluate({ trades: weak, frozenAt: 100, expected }).performanceStatus, 'PROMISING');
  const losing = Array.from({ length: 6 }, (_, i) => mk(150 + i, -1));
  assert.equal(forwardEvaluate({ trades: losing, frozenAt: 100, expected }).performanceStatus, 'FAILED');
  const validated = Array.from({ length: 20 }, (_, i) => mk(200 + i, 0.6));
  assert.equal(forwardEvaluate({ trades: validated, frozenAt: 100, expected }).performanceStatus, 'VALIDATED');
});

test('snapshots validate and refreeze on schedule', () => {
  const now = Date.UTC(2026, 11, 12);
  const entry = { profile: 'live', symbol: 'GBPUSDUSDT', strategyId: 'FOREX:MTF_BREAK_RETEST', config: {} };
  const snap = makeSnapshot({ now, entries: [entry, { profile: 'nope', symbol: 'X', strategyId: 'y', config: {} }] });
  const state = validateState(JSON.parse(JSON.stringify(snap)));
  assert.equal(state.entries.length, 1);
  assert.equal(validateState(null), null);
  assert.equal(validateState({ version: 2, frozenAt: 1, entries: [] }), null);
  assert.equal(shouldRefreeze(null, now), true);
  assert.equal(shouldRefreeze(state, now + 7 * DAY), true);
  assert.equal(shouldRefreeze(state, now + 1 * DAY), false);
});
