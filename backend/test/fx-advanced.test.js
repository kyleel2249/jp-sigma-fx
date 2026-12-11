import test from 'node:test';
import assert from 'node:assert/strict';
import { isFxMarketOpen, fxOpenMsBetween, fxClosureAt } from '../functions/_lib/fx-market-hours.js';
import { noteProviderResult, rankProviders, providerHealth, resetProviderHealth } from '../functions/_lib/fx-provider-policy.js';
import { getFxCandles, resetFxFeed, fxFeedHealth } from '../functions/_lib/fx-feed.js';
import { resetBreakers } from '../functions/_lib/feed-breaker.js';

const H = 3_600_000;

test('Christmas Day and New Year are closures, merged with the weekend without double counting', () => {
  assert.equal(isFxMarketOpen(Date.UTC(2026, 11, 24, 21, 30)), true);        // Thursday 16:30 New York
  assert.equal(isFxMarketOpen(Date.UTC(2026, 11, 25, 12)), false);
  assert.equal(fxClosureAt(Date.UTC(2026, 11, 25, 12)).reason, 'holiday');
  assert.equal(isFxMarketOpen(Date.UTC(2026, 11, 31, 23)), false);
  assert.equal(isFxMarketOpen(Date.UTC(2027, 0, 4, 12)), true);
  assert.equal(fxClosureAt(Date.UTC(2026, 11, 23, 12)), null);
  // Thursday 12:00 to Monday 12:00 UTC over Christmas 2026: 10 open hours Thursday, 14 from the Sunday reopen.
  assert.equal(fxOpenMsBetween(Date.UTC(2026, 11, 24, 12), Date.UTC(2026, 11, 28, 12)) / H, 24);
  // A holiday on a weekday removes exactly one day: Wednesday 2025-12-24 12:00 to Friday 12:00 UTC.
  assert.equal(fxOpenMsBetween(Date.UTC(2025, 11, 24, 12), Date.UTC(2025, 11, 26, 12)) / H, 24);
});

test('a spot provider that keeps failing is tried after a healthy one; Bitget CFD never moves ahead', () => {
  resetProviderHealth();
  const names = ['twelve_data', 'alpha_vantage', 'bitget_cfd'];
  assert.deepEqual(rankProviders(names), names, 'no evidence keeps the configured order');
  for (let i = 0; i < 4; i++) noteProviderResult('twelve_data', false, null);
  assert.deepEqual(rankProviders(names), names, 'four samples are not enough to demote');
  for (let i = 0; i < 4; i++) noteProviderResult('twelve_data', false, null);
  assert.deepEqual(rankProviders(names), ['alpha_vantage', 'twelve_data', 'bitget_cfd']);
  assert.deepEqual(rankProviders(names, { FX_ADAPTIVE_PROVIDER_ORDER: 'false' }), names);
  for (let i = 0; i < 12; i++) noteProviderResult('twelve_data', true, 120);
  assert.deepEqual(rankProviders(names), names, 'recovery restores the configured order');
  assert.ok(providerHealth('twelve_data').successRate > 0.5);
  assert.equal(providerHealth('twelve_data').latencyMs, 120);
});

test('the feed records provider health and reports the attempt order', async () => {
  resetBreakers(); resetFxFeed();
  const now = Date.UTC(2026, 11, 2, 10, 7);
  await getFxCandles({ TWELVE_DATA_API_KEY: 'k' }, 'EURUSD', '1h', { fetchImpl: async () => new Response('{}', { status: 500 }), now }).catch(() => null);
  const h = fxFeedHealth({ TWELVE_DATA_API_KEY: 'k' }, now);
  assert.equal(h.providers[0].health.samples, 1);
  assert.ok(Array.isArray(h.attemptOrder));
  assert.equal(h.closure, null);
});
