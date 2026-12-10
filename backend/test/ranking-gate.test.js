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

test('legacy Gold orders are refused by the Forex-only instrument boundary', async () => {
  const ranking = { generatedAt: MONDAY - 86_400_000, eligible: [{ strategyId: 'gold-breakout-retest', symbol: 'GBPUSDUSDT', score: 1 }], benched: [] };
  for (const db of [dbWith(ranking), dbWith(null)]) {
    const { response, reached } = await run(db, goldLive);
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error, 'symbol_not_in_trading_universe');
    assert.equal(reached, false);
  }
  const demo = await run(dbWith(null), { ...goldLive, requestedMode: 'demo' });
  assert.equal(demo.response.status, 422);
  assert.equal(demo.reached, false);
});
