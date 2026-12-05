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

test('live orders are refused at weekends; demo and paper orders still pass', async () => {
  const live = await run({ symbol: 'SOLUSDT', requestedMode: 'live' }, SAT);
  assert.equal(live.response.status, 423);
  assert.equal((await live.response.json()).error, 'weekend_research_window');
  assert.equal(live.reached, false);
  assert.equal((await run({ symbol: 'SOLUSDT', requestedMode: 'demo' }, SAT)).reached, true);
  assert.equal((await run({ symbol: 'SOLUSDT' }, SUN)).reached, true);
  assert.equal((await run({ symbol: 'SOLUSDT', requestedMode: 'live' }, MON)).reached, true);
});

test('strategy eligibility: bootstrapping, best-only, and stale rankings', () => {
  const now = Date.UTC(2026, 11, 7, 9);
  assert.equal(strategyEligibility(null, 'gold-breakout-retest', 'XAUTUSDT', now).allowed, true);
  const ranking = { generatedAt: now - 3_600_000, eligible: [{ strategyId: 'gold-breakout-retest', symbol: 'XAUTUSDT', score: 2 }] };
  assert.equal(strategyEligibility(ranking, 'gold-breakout-retest', 'XAUTUSDT', now).allowed, true);
  assert.equal(strategyEligibility(ranking, 'gold-breakout-retest', 'SOLUSDT', now).reason, 'strategy_not_among_best_ranked');
  const stale = { ...ranking, generatedAt: now - RANKING_MAX_AGE_MS - 1 };
  assert.equal(strategyEligibility(stale, 'gold-breakout-retest', 'XAUTUSDT', now).reason, 'weekend_ranking_stale');
});

test('posted rankings are sanitised: universe only, server-side timestamp', () => {
  const now = Date.UTC(2026, 11, 7);
  const out = sanitizeRankings({
    generatedAt: 1,
    eligible: [
      { strategyId: 'gold-breakout-retest', symbol: 'XAUTUSDT', score: 1.5 },
      { strategyId: 'gold-breakout-retest', symbol: 'BTCUSDT', score: 9 },
      { strategyId: 'Bad Id!', symbol: 'SOLUSDT', score: 1 },
    ],
    benched: [{ strategyId: 'gold-breakout-retest', symbol: 'SOPHUSDT', reasons: ['too_few_trades'] }],
  }, now);
  assert.equal(out.generatedAt, now);
  assert.deepEqual(out.eligible.map((e) => e.symbol), ['XAUTUSDT']);
  assert.equal(out.benched.length, 1);
  assert.equal(sanitizeRankings({}, now), null);
  assert.equal(sanitizeRankings(null, now), null);
});
