import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest as middleware } from '../functions/api/_middleware.js';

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

test('live Gold orders are refused when the strategy is not in the latest weekend ranking', async () => {
  const ranking = { generatedAt: MONDAY - 86_400_000, eligible: [{ strategyId: 'gold-breakout-retest', symbol: 'SOLUSDT', score: 1 }], benched: [] };
  const { response, reached } = await run(dbWith(ranking), goldLive);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'strategy_not_among_best_ranked');
  assert.equal(reached, false);
});

test('live Gold orders pass when ranked best, before any ranking exists, and for demo orders', async () => {
  const ranked = { generatedAt: MONDAY - 86_400_000, eligible: [{ strategyId: 'gold-breakout-retest', symbol: 'XAUTUSDT', score: 1 }], benched: [] };
  assert.equal((await run(dbWith(ranked), goldLive)).reached, true);
  assert.equal((await run(dbWith(null), goldLive)).reached, true);
  const notRanked = { generatedAt: MONDAY - 86_400_000, eligible: [], benched: [] };
  assert.equal((await run(dbWith(notRanked), { ...goldLive, requestedMode: 'demo' })).reached, true);
});
