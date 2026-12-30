import test from 'node:test';
import assert from 'node:assert/strict';
import { RANKABLE_SYMBOLS, sanitizeRankings, strategyEligibility } from '../functions/_lib/strategy-rankings.js';
import { mergeForwardTrades, carryForward, validateState, makeSnapshot } from '../functions/_lib/research-lab.js';

test('every supported FX and Gold strategy can be ranked and pass its instrument-specific live gate', () => {
  const ranking = sanitizeRankings({ eligible: RANKABLE_SYMBOLS.map((symbol) => ({ strategyId: 'FOREX:MTF_BREAK_RETEST', symbol, score: 1 })) });
  assert.deepEqual(RANKABLE_SYMBOLS, ['GBPUSDUSDT', 'XAUUSDT']);
  assert.equal(strategyEligibility(ranking, 'FOREX:MTF_BREAK_RETEST', 'GBPUSDUSDT').allowed, true);
  const gold = sanitizeRankings({ eligible: ['GOLD:MTF_BREAK_RETEST', 'GOLD:SCALP_EMA_MOMENTUM'].map(strategyId => ({ strategyId, symbol: 'XAUUSDT', score: 1 })) });
  for (const strategyId of ['GOLD:MTF_BREAK_RETEST', 'GOLD:SCALP_EMA_MOMENTUM']) assert.equal(strategyEligibility(gold, strategyId, 'XAUUSDT').allowed, true);
  assert.equal(strategyEligibility(ranking, 'FOREX:MTF_BREAK_RETEST', 'XAUUSDT').allowed, false);
});

const trade = (t, bars = 2) => ({ t, gross: 1, costR: 0.1, bars });
const M = 900_000;

test('the forward ledger keeps old trades, ignores earlier and overlapping ones', () => {
  const first = mergeForwardTrades([], [trade(0), trade(10 * M)], 5 * M);
  assert.deepEqual(first.map((t) => t.t), [10 * M]);
  const later = mergeForwardTrades(first, [trade(11 * M), trade(20 * M)], 5 * M);
  assert.deepEqual(later.map((t) => t.t), [10 * M, 20 * M]);
  assert.deepEqual(mergeForwardTrades(later, [], 5 * M).length, 2);
});

test('unchanged rules keep their sample across a new freeze; changed rules restart', () => {
  const entry = { profile: 'live', symbol: 'GBPUSDUSDT', strategyId: 'fx-break-retest', config: {}, rules: 'a', fingerprint: 'a:{}', expected: { expectancyR: 1 } };
  const previous = { entries: [{ ...entry, since: 1, trades: [trade(2)] }] };
  const [kept] = carryForward(previous, [{ ...entry, expected: { expectancyR: 9 } }], 100);
  assert.equal(kept.since, 1);
  assert.equal(kept.trades.length, 1);
  assert.equal(kept.expected.expectancyR, 1);
  const [restarted] = carryForward(previous, [{ ...entry, rules: 'b', fingerprint: 'b:{}' }], 100);
  assert.equal(restarted.since, 100);
  assert.deepEqual(restarted.trades, []);
});

test('a snapshot written before the ledger still loads', () => {
  const state = validateState(makeSnapshot({ now: 50, entries: [{ profile: 'live', symbol: 'EURUSDUSDT', strategyId: 'fx-break-retest', config: {} }] }));
  assert.equal(state.entries[0].since, 50);
  assert.deepEqual(state.entries[0].trades, []);
});
