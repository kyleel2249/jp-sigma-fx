import test from 'node:test';
import assert from 'node:assert/strict';
import { INTERVAL_MS } from '../functions/_lib/feed-validation.js';
import { resetBreakers } from '../functions/_lib/feed-breaker.js';
import { getFxCandles, resetFxFeed, isFreshForExecution, fxFeedHealthShared, BITGET_PROVIDER } from '../functions/_lib/fx-feed.js';
import { isFxMarketOpen, fxOpenMsBetween } from '../functions/_lib/fx-market-hours.js';
import { classifyFailure, redact } from '../functions/_lib/fx-provider-policy.js';
import { onRequestGet as fxEndpoint } from '../functions/api/market/fx.js';
import { makeD1 } from './helpers-d1.js';

const NOW = Date.UTC(2026, 11, 2, 10, 7);   // Wednesday 10:07 UTC
const M5 = INTERVAL_MS['5m'], H1 = INTERVAL_MS['1h'];
const reset = () => { resetBreakers(); resetFxFeed(); };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** Behaves like Bitget: `limit` bars newest first, including the bar that is still forming; history pages are empty. */
function bitgetServer({ ms = M5, now = () => NOW, price = 1.1, lastOpen } = {}) {
  const server = async (url) => {
    server.calls += 1;
    if (/history-candles/.test(String(url))) return reply({ code: '00000', msg: 'success', data: [] });
    const size = Number(new URL(url).searchParams.get('limit'));
    const newest = lastOpen ?? Math.floor(now() / ms) * ms;
    return reply({ code: '00000', msg: 'success', data: Array.from({ length: size }, (_, i) => [String(newest - i * ms), String(price), String(price * 1.001), String(price * 0.999), String(price), '1', String(price)]) });
  };
  server.calls = 0;
  return server;
}
const env0 = {};

test('the forming candle no longer leaves a small request one bar short', async () => {
  reset();
  const r = await getFxCandles(env0, 'EURUSD', '5m', { limit: 80, now: NOW, fetchImpl: bitgetServer() });
  assert.equal(r.ok, true, JSON.stringify(r.attempts));
  assert.equal(r.candles.length, 80);
});

test('current data is fresh for execution at every point inside a bar', async () => {
  for (let offset = 0; offset < M5; offset += 30_000) {
    reset();
    const now = Math.floor(NOW / M5) * M5 + offset;
    const r = await getFxCandles(env0, 'EURUSD', '5m', { limit: 120, now, fetchImpl: bitgetServer({ now: () => now }) });
    assert.equal(isFreshForExecution(r, '5m', now), true, `offset ${offset / 1000}s`);
  }
});

test('data older than one bar plus a minute cannot price an order', () => {
  const lastBarAt = Math.floor(NOW / M5) * M5 - 3 * M5;
  assert.equal(isFreshForExecution({ ok: true, lastBarAt }, '5m', NOW), false);
  assert.equal(isFreshForExecution({ ok: false }, '5m', NOW), false);
});

test('market hours follow New York time, including daylight saving', () => {
  assert.equal(isFxMarketOpen(Date.UTC(2026, 11, 4, 21, 59)), true);    // Friday, winter: close 22:00 UTC
  assert.equal(isFxMarketOpen(Date.UTC(2026, 11, 4, 22, 0)), false);
  assert.equal(isFxMarketOpen(Date.UTC(2026, 11, 6, 21, 59)), false);
  assert.equal(isFxMarketOpen(Date.UTC(2026, 11, 6, 22, 0)), true);
  assert.equal(isFxMarketOpen(Date.UTC(2026, 6, 3, 21, 0)), false);     // summer: close 21:00 UTC
  assert.equal(fxOpenMsBetween(Date.UTC(2026, 11, 4, 21), Date.UTC(2026, 11, 6, 23)), 2 * H1);
});

test('weekend and just-after-open data is valid, not a provider failure, and is not re-requested every call', async () => {
  const friday = Date.UTC(2026, 11, 4, 21);
  for (const now of [Date.UTC(2026, 11, 5, 12), Date.UTC(2026, 11, 6, 22, 30)]) {
    reset();
    const server = bitgetServer({ ms: H1, lastOpen: friday });
    const r = await getFxCandles(env0, 'EURUSD', '1h', { now, fetchImpl: server });
    assert.equal(r.ok, true, JSON.stringify(r.attempts));
    assert.equal(isFreshForExecution(r, '1h', now), false, 'old bars never open a position');
    await getFxCandles(env0, 'EURUSD', '1h', { now: now + 5_000, fetchImpl: server });
    assert.equal(server.calls, 1);
  }
});

test('one request per bar, whatever limit the callers ask for', async () => {
  reset();
  let now = Math.floor(NOW / M5) * M5 + 10_000;
  const server = bitgetServer({ now: () => now });
  for (let i = 0; i < 20; i++) await getFxCandles(env0, 'EURUSD', '5m', { limit: 80 + i, now: now + i * 10_000, fetchImpl: server });
  assert.equal(server.calls, 1);
  now += M5;
  const next = await getFxCandles(env0, 'EURUSD', '5m', { now, fetchImpl: server });
  assert.equal(server.calls, 2);
  assert.equal(next.lastBarAt, Math.floor(now / M5) * M5 - M5);
});

test('a rate limit holds the provider for every pair, across Worker instances', async () => {
  reset();
  const db = makeD1();
  const env = { LEDGER_DB: db };
  let calls = 0;
  const limited = async () => { calls += 1; return reply({ code: '429', msg: 'Too many requests' }, 429); };
  await getFxCandles(env, 'EURUSD', '5m', { now: NOW, fetchImpl: limited });
  const other = await getFxCandles(env, 'GBPUSD', '5m', { now: NOW + 1000, fetchImpl: limited });
  assert.equal(calls, 1);
  assert.equal(other.attempts[0].status, 'cooling_down');
  assert.ok(other.retryInMs > 0);
  reset();                                                   // a new instance reads the hold from D1
  await getFxCandles(env, 'USDJPY', '5m', { now: NOW + 2000, fetchImpl: limited });
  assert.equal(calls, 1);
  assert.equal((await fxFeedHealthShared(env, NOW + 2000)).providers[0].held, 'rate_limit');
});

test('failure kinds decide how long a provider is left alone', () => {
  const day = classifyFailure('daily limit reached', 429, NOW);
  assert.equal(day.until, Date.UTC(2026, 11, 3));
  assert.equal(classifyFailure('invalid api key', 401, NOW).kind, 'auth');
  assert.equal(classifyFailure('http_500', 500, NOW).scope, 'feed');
});

test('secrets echoed by a provider never reach the response', async () => {
  reset();
  const env = { BITGET_SECRET_KEY: 'TOPSECRETKEY99' };
  const echo = async () => reply({ code: '40001', msg: 'rejected request signed with TOPSECRETKEY99' });
  const response = await fxEndpoint({ request: new Request('https://x/api/market/fx?pair=EURUSD'), env, fetchImpl: echo });
  const text = await response.text();
  assert.equal(response.status, 503);
  assert.ok(!text.includes('TOPSECRETKEY99'), text);
  assert.ok(Number(response.headers.get('retry-after')) > 0);
  assert.equal(redact('url?apikey=abcdef123456&x=1'), 'url?apikey=***&x=1');
});

test('a dropped connection or gateway error is retried once', async () => {
  for (const first of ['drop', 502]) {
    reset();
    const server = bitgetServer();
    let calls = 0;
    const flaky = async (url) => { calls += 1; if (calls > 1) return server(url); if (first === 'drop') throw new TypeError('network'); return reply({}, first); };
    assert.equal((await getFxCandles(env0, 'EURUSD', '5m', { now: NOW, fetchImpl: flaky })).ok, true);
    assert.equal(calls, 2);
  }
});

test('when Bitget fails the last good series is served and labelled', async () => {
  reset();
  await getFxCandles(env0, 'EURUSD', '5m', { now: NOW, fetchImpl: bitgetServer() });
  const later = NOW + M5 + 60_000;
  const r = await getFxCandles(env0, 'EURUSD', '5m', { now: later, fetchImpl: async () => reply({}, 500) });
  assert.equal(r.ok, true);
  assert.equal(r.servedFromLastGood, true);
  const tooOld = await getFxCandles(env0, 'EURUSD', '5m', { now: NOW + 12 * M5, fetchImpl: async () => reply({}, 500) });
  assert.equal(tooOld.ok, false);
});

test('the shared cache spares a new instance an upstream request', async () => {
  reset();
  const env = { LEDGER_DB: makeD1() };
  const server = bitgetServer();
  await getFxCandles(env, 'EURUSD', '5m', { now: NOW, fetchImpl: server });
  reset();
  const again = await getFxCandles(env, 'EURUSD', '5m', { now: NOW + 20_000, fetchImpl: server });
  assert.equal(again.cached, true);
  assert.equal(server.calls, 1);
});

test('the per-minute budget skips the provider without penalising it', async () => {
  reset();
  const env = { FX_BITGET_RPM: '2' };
  const server = bitgetServer();
  for (const pair of ['EURUSD', 'GBPUSD']) await getFxCandles(env, pair, '5m', { now: NOW, fetchImpl: server });
  const third = await getFxCandles(env, 'USDJPY', '5m', { now: NOW, fetchImpl: server });
  assert.equal(third.attempts[0].status, 'throttled');
  assert.equal(server.calls, 2);
  assert.equal((await getFxCandles(env, 'USDJPY', '5m', { now: NOW + 61_000, fetchImpl: server })).ok, true);
});

test('candles cached by any other source are never served', async () => {
  reset();
  const stale = Array.from({ length: 250 }, (_, i) => ({ t: Math.floor(NOW / H1) * H1 - (250 - i) * H1, o: 2, h: 2.002, l: 1.998, c: 2, v: 1 }));
  const row = { provider: 'twelve_data', fetched_at: NOW, size: 400, candles_json: JSON.stringify(stale) };
  const db = { prepare: (sql) => ({ bind: () => ({ first: async () => (/fx_candle_cache/.test(sql) ? row : null), all: async () => ({ results: [] }), run: async () => ({}) }) }) };
  const server = bitgetServer({ ms: H1, price: 1.3 });
  const r = await getFxCandles({ LEDGER_DB: db }, 'GBPUSD', '1h', { now: NOW, fetchImpl: server });
  assert.equal(r.ok, true);
  assert.equal(r.provider, BITGET_PROVIDER);
  assert.ok(r.candles.every((c) => c.c === 1.3), 'no candle from the other source');
  assert.equal(server.calls, 1);
});
