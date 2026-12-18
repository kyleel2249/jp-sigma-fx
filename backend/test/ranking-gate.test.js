import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest as middleware } from '../functions/api/_middleware.js';
import { strategyEligibility, sanitizeRankings } from '../functions/_lib/strategy-rankings.js';

const MONDAY = Date.UTC(2026, 11, 7, 10);

// Answers only the ranking query; every other D1 query returns nothing.
const dbWith = (ranking) => ({
  prepare: (sql) => ({
    bind: () => ({
      first: async () => (String(sql).includes('strategy_state') && ranking ? { state_json: JSON.stringify(ranking) } : null),
      all: async () => ({ results: [] }),
      run: async () => ({}),
    }),
  }),
});

const run = async (db, body) => {
  let reached = false;
  const next = async () => { reached = true; return new Response('{}', { status: 200 }); };
  const request = new Request('https://x/api/orders', { method: 'POST', body: JSON.stringify(body) });
  const response = await middleware({ request, env: { LEDGER_DB: db }, next, nowMs: MONDAY });
  return { response, reached };
};

const goldLive = { symbol: 'XAUTUSDT', requestedMode: 'live', agentId: 'gold-xautusdt' };

test('legacy Gold orders are refused by the Forex-only instrument boundary', async () => {
  const ranking = { generatedAt: MONDAY - 86_400_000, eligible: [{ strategyId: 'fx-break-retest', symbol: 'GBPUSDUSDT', score: 1 }], benched: [] };
  for (const db of [dbWith(ranking), dbWith(null)]) {
    const { response, reached } = await run(db, goldLive);
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error, 'symbol_not_in_trading_universe');
    assert.equal(reached, false);
  }
  const paper = await run(dbWith(null), { ...goldLive, requestedMode: undefined });
  assert.equal(paper.response.status, 422);
  assert.equal(paper.reached, false);
});


test('rankings remain advisory for the one approved GBPUSD MTF strategy', () => {
  const fresh = { generatedAt: MONDAY - 86_400_000, eligible: [{ strategyId: 'FOREX:MTF_BREAK_RETEST', symbol: 'GBPUSDUSDT', score: 90 }], benched: [] };
  assert.equal(strategyEligibility(fresh, 'FOREX:MTF_BREAK_RETEST', 'GBPUSDUSDT', MONDAY).allowed, true);
  assert.equal(strategyEligibility({ ...fresh, generatedAt: MONDAY - 30 * 86_400_000 }, 'FOREX:MTF_BREAK_RETEST', 'GBPUSDUSDT', MONDAY).allowed, true);
  assert.equal(strategyEligibility(null, 'FOREX:MTF_BREAK_RETEST', 'GBPUSDUSDT', MONDAY).allowed, true);
  assert.equal(strategyEligibility(fresh, 'fx-break-retest', 'GBPUSDUSDT', MONDAY).allowed, false);
  assert.equal(strategyEligibility(fresh, 'FOREX:MTF_BREAK_RETEST', 'EURUSDUSDT', MONDAY).allowed, false);
});


test('ranking sanitizer accepts only the canonical GBPUSD MTF strategy and perpetual', () => {
  const valid = sanitizeRankings({
    eligible: [{ strategyId: 'FOREX:MTF_BREAK_RETEST', symbol: 'GBPUSDUSDT', score: 90 }],
    benched: [{ strategyId: 'FOREX:MTF_BREAK_RETEST', symbol: 'GBPUSDUSDT', status: 'UNPROVEN', reasons: [] }],
  }, MONDAY);
  assert.equal(valid.eligible.length, 1);
  assert.equal(valid.eligible[0].strategyId, 'FOREX:MTF_BREAK_RETEST');
  assert.equal(valid.benched.length, 0, 'UNPROVEN must not be published as a strategy rejection');
  const invalid = sanitizeRankings({
    eligible: [
      { strategyId: 'fx-break-retest', symbol: 'GBPUSDUSDT', score: 90 },
      { strategyId: 'FOREX:MTF_BREAK_RETEST', symbol: 'EURUSDUSDT', score: 90 },
    ], benched: [],
  }, MONDAY);
  assert.deepEqual(invalid.eligible, []);
});
