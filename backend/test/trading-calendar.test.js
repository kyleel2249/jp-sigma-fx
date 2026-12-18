import test from 'node:test';
import assert from 'node:assert/strict';
import { weekendResearchWindow, tradingPhase, nextLiveOpen } from '../functions/_lib/trading-calendar.js';
import { strategyEligibility, sanitizeRankings, RANKING_MAX_AGE_MS } from '../functions/_lib/strategy-rankings.js';
import { onRequest as middleware } from '../functions/api/_middleware.js';

const FRI = Date.UTC(2026, 11, 4, 23, 59);
const SAT = Date.UTC(2026, 11, 5, 0, 0);
const SUN = Date.UTC(2026, 11, 6, 23, 59);
const MON = Date.UTC(2026, 11, 7, 0, 0);

test('weekends are Saturday and Sunday UTC; Monday 00:00 reopens live trading', () => {
  assert.equal(weekendResearchWindow(new Date(FRI)), false);
  assert.equal(weekendResearchWindow(new Date(SAT)), true);
  assert.equal(weekendResearchWindow(new Date(SUN)), true);
  assert.equal(weekendResearchWindow(new Date(MON)), false);
  assert.equal(tradingPhase(new Date(SAT)).nextLiveOpenAt, '2026-12-07T00:00:00.000Z');
  assert.equal(nextLiveOpen(new Date(SUN)).toISOString(), '2026-12-07T00:00:00.000Z');
  assert.equal(nextLiveOpen(new Date(MON)), null);
  assert.equal(tradingPhase(new Date(MON)).liveTradingAllowed, true);
});

const post = (body) => new Request('https://x/api/orders', { method: 'POST', body: JSON.stringify(body) });
const run = (body, nowMs) => {
  let reached = false;
  const next = async () => { reached = true; return new Response('{}', { status: 200 }); };
  return middleware({ request: post(body), env: {}, next, nowMs }).then((response) => ({ response, reached }));
};

test('legacy non-Forex contracts are blocked before weekend/session routing', async () => {
  for (const requestedMode of ['live', undefined]) {
    const result = await run({ symbol: 'SOLUSDT', requestedMode }, SAT);
    assert.equal(result.response.status, 422);
    assert.equal(result.reached, false);
  }
});

test('UNPROVEN GBPUSD MTF remains eligible without a ranking; all other strategies and instruments are rejected', () => {
  const now = Date.UTC(2026, 11, 7, 9);
  const strategy = 'FOREX:MTF_BREAK_RETEST';
  assert.equal(strategyEligibility(null, strategy, 'GBPUSDUSDT', now).allowed, true);
  const ranking = { generatedAt: now - 3_600_000, eligible: [{ strategyId: strategy, symbol: 'GBPUSDUSDT', score: 2 }] };
  assert.equal(strategyEligibility(ranking, strategy, 'GBPUSDUSDT', now).allowed, true);
  assert.equal(strategyEligibility(ranking, 'fx-break-retest', 'GBPUSDUSDT', now).reason, 'strategy_not_allowed');
  assert.equal(strategyEligibility(ranking, strategy, 'EURUSDUSDT', now).reason, 'non_dedicated_instrument');
  const stale = { ...ranking, generatedAt: now - RANKING_MAX_AGE_MS - 1 };
  assert.equal(strategyEligibility(stale, strategy, 'GBPUSDUSDT', now).allowed, true,
    'stale ranking is advisory and cannot veto UNPROVEN evidence collection');
});

test('posted rankings are sanitised: universe only, server-side timestamp', () => {
  const now = Date.UTC(2026, 11, 7);
  const out = sanitizeRankings({
    generatedAt: 1,
    eligible: [
      { strategyId: 'FOREX:MTF_BREAK_RETEST', symbol: 'GBPUSDUSDT', score: 1.5 },
      { strategyId: 'FOREX:MTF_BREAK_RETEST', symbol: 'BTCUSDT', score: 9 },
      { strategyId: 'fx-break-retest', symbol: 'GBPUSDUSDT', score: 1 },
      { strategyId: 'Bad Id!', symbol: 'SOLUSDT', score: 1 },
    ],
    benched: [{ strategyId: 'FOREX:MTF_BREAK_RETEST', symbol: 'GBPUSDUSDT', reasons: ['unproven'] }],
  }, now);
  assert.equal(out.generatedAt, now);
  assert.deepEqual(out.eligible.map((e) => e.symbol), ['GBPUSDUSDT']);
  assert.equal(out.benched.length, 0, 'UNPROVEN is not a genuine failure and cannot be benched');
  assert.equal(sanitizeRankings({}, now), null);
  assert.equal(sanitizeRankings(null, now), null);
});
