import test from 'node:test';
import assert from 'node:assert/strict';
import { INTERVAL_MS } from '../functions/_lib/feed-validation.js';
import { resetBreakers } from '../functions/_lib/feed-breaker.js';
import { getFxCandles, resetFxFeed, isFreshForExecution, fxFeedHealthShared } from '../functions/_lib/fx-feed.js';
import { isFxMarketOpen, fxOpenMsBetween } from '../functions/_lib/fx-market-hours.js';
import { classifyFailure, redact } from '../functions/_lib/fx-provider-policy.js';
import { markAllDemoPositions, executeDemoOrder } from '../functions/_lib/demo-execution.js';
import { onRequestGet as fxEndpoint } from '../functions/api/market/fx.js';
import { makeD1 } from './helpers-d1.js';

const NOW = Date.UTC(2026, 11, 2, 10, 7);   // Wednesday 10:07 UTC
const M5 = INTERVAL_MS['5m'], H1 = INTERVAL_MS['1h'];
const reset = () => { resetBreakers(); resetFxFeed(); };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const stamp = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ');

/** Behaves like Twelve Data: `outputsize` bars newest first, including the bar that is still forming. */
function twelveServer({ ms = M5, now = () => NOW, price = 1.1, lastOpen } = {}) {
  const server = async (url) => {
    server.calls += 1;
    const size = Number(new URL(url).searchParams.get('outputsize'));
    const newest = lastOpen ?? Math.floor(now() / ms) * ms;
    return reply({ status: 'ok', values: Array.from({ length: size }, (_, i) => ({ datetime: stamp(newest - i * ms), open: String(price), high: String(price * 1.001), low: String(price * 0.999), close: String(price) })) });
  };
  server.calls = 0;
  return server;
}
const key = { TWELVE_DATA_API_KEY: 'secretkey123' };

test('the forming candle no longer leaves a small request one bar short', async () => {
  reset();
  const r = await getFxCandles(key, 'EURUSD', '5m', { limit: 80, now: NOW, fetchImpl: twelveServer() });
  assert.equal(r.ok, true, JSON.stringify(r.attempts));
  assert.equal(r.candles.length, 80);
});

test('current data is fresh for execution at every point inside a bar', async () => {
  for (let offset = 0; offset < M5; offset += 30_000) {
    reset();
    const now = Math.floor(NOW / M5) * M5 + offset;
    const r = await getFxCandles(key, 'EURUSD', '5m', { limit: 120, now, fetchImpl: twelveServer({ now: () => now }) });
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
    const server = twelveServer({ ms: H1, lastOpen: friday });
    const r = await getFxCandles(key, 'EURUSD', '1h', { now, fetchImpl: server });
    assert.equal(r.ok, true, JSON.stringify(r.attempts));
    assert.equal(isFreshForExecution(r, '1h', now), false, 'old bars never open a position');
    await getFxCandles(key, 'EURUSD', '1h', { now: now + 5_000, fetchImpl: server });
    assert.equal(server.calls, 1);
  }
});

test('one request per bar, whatever limit the callers ask for', async () => {
  reset();
  let now = Math.floor(NOW / M5) * M5 + 10_000;
  const server = twelveServer({ now: () => now });
  for (let i = 0; i < 20; i++) await getFxCandles(key, 'EURUSD', '5m', { limit: 80 + i, now: now + i * 10_000, fetchImpl: server });
  assert.equal(server.calls, 1);
  now += M5;
  const next = await getFxCandles(key, 'EURUSD', '5m', { now, fetchImpl: server });
  assert.equal(server.calls, 2);
  assert.equal(next.lastBarAt, Math.floor(now / M5) * M5 - M5);
});

test('a rate limit holds the provider for every pair, across Worker instances', async () => {
  reset();
  const db = makeD1();
  const env = { ...key, LEDGER_DB: db };
  let calls = 0;
  const limited = async () => { calls += 1; return reply({ status: 'error', code: 429, message: 'You have run out of API credits for the current minute' }); };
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
  const day = classifyFailure('You have run out of API credits for the day', 429, NOW);
  assert.equal(day.until, Date.UTC(2026, 11, 3));
  assert.equal(classifyFailure('**apikey** parameter is incorrect or not specified', 401, NOW).kind, 'auth');
  assert.equal(classifyFailure('This is a premium endpoint', undefined, NOW).kind, 'plan');
  assert.equal(classifyFailure('http_500', 500, NOW).scope, 'feed');
});

test('API keys echoed by a provider never reach the response', async () => {
  reset();
  const env = { ALPHAVANTAGE_API_KEY: 'TOPSECRETKEY99', ALPHAVANTAGE_FX_INTRADAY_PREMIUM: 'true' };
  const echo = async () => reply({ Information: 'We have detected your API key as TOPSECRETKEY99 and our standard rate limit is 25 requests per day.' });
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
    const server = twelveServer();
    let calls = 0;
    const flaky = async (url) => { calls += 1; if (calls > 1) return server(url); if (first === 'drop') throw new TypeError('network'); return reply({}, first); };
    assert.equal((await getFxCandles(key, 'EURUSD', '5m', { now: NOW, fetchImpl: flaky })).ok, true);
    assert.equal(calls, 2);
  }
});

test('when every provider fails the last good series is served and labelled', async () => {
  reset();
  await getFxCandles(key, 'EURUSD', '5m', { now: NOW, fetchImpl: twelveServer() });
  const later = NOW + M5 + 60_000;
  const r = await getFxCandles(key, 'EURUSD', '5m', { now: later, fetchImpl: async () => reply({}, 500) });
  assert.equal(r.ok, true);
  assert.equal(r.servedFromLastGood, true);
  const tooOld = await getFxCandles(key, 'EURUSD', '5m', { now: NOW + 12 * M5, fetchImpl: async () => reply({}, 500) });
  assert.equal(tooOld.ok, false);
});

test('the shared cache spares a new instance an upstream request', async () => {
  reset();
  const env = { ...key, LEDGER_DB: makeD1() };
  const server = twelveServer();
  await getFxCandles(env, 'EURUSD', '5m', { now: NOW, fetchImpl: server });
  reset();
  const again = await getFxCandles(env, 'EURUSD', '5m', { now: NOW + 20_000, fetchImpl: server });
  assert.equal(again.cached, true);
  assert.equal(server.calls, 1);
});

test('the per-minute budget skips a provider without penalising it', async () => {
  reset();
  const env = { ...key, FX_TWELVE_DATA_RPM: '2' };
  const server = twelveServer();
  for (const pair of ['EURUSD', 'GBPUSD']) await getFxCandles(env, pair, '5m', { now: NOW, fetchImpl: server });
  const third = await getFxCandles(env, 'USDJPY', '5m', { now: NOW, fetchImpl: server });
  assert.equal(third.attempts[0].status, 'throttled');
  assert.equal(server.calls, 2);
  assert.equal((await getFxCandles(env, 'USDJPY', '5m', { now: NOW + 61_000, fetchImpl: server })).ok, true);
});

test('Bitget CFD prices never silently replace spot FX references', async () => {
  reset();
  const env = { ...key, BITGET_API_KEY: 'k1234', BITGET_SECRET_KEY: 's1234', BITGET_API_PASSPHRASE: 'p1234' };
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'api.twelvedata.com') return reply({}, 500);
    assert.equal(u.pathname, '/api/v3/cfd/market/history-candlestick');
    const end = Number(u.searchParams.get('endTime'));
    const newest = Math.floor(end / H1) * H1;
    return reply({ code: '00000', data: Array.from({ length: 100 }, (_, i) => [String(newest - i * H1), '1.1', '1.101', '1.099', '1.1']) });
  };
  const blocked = await getFxCandles(env, 'EURUSD', '1h', { now: NOW, fetchImpl });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.attempts.at(-1).status, 'incompatible_price_basis');
  reset();
  const optedIn = await getFxCandles({ ...env, FX_ALLOW_CFD_PRICE_FALLBACK: 'true' }, 'EURUSD', '1h', { now: NOW, fetchImpl });
  assert.equal(optedIn.ok, true, JSON.stringify(optedIn.attempts));
  assert.equal(optedIn.provider, 'bitget_cfd');
  assert.equal(optedIn.priceBasis, 'venue_cfd');
  assert.ok(optedIn.candles.length >= 201);
});

test('open spot FX Demo positions are priced and closed by the scheduled mark pass', async () => {
  reset();
  const env = { ...key, LEDGER_DB: makeD1() };
  const order = { clientOrderId: 'reliability-0001', symbol: 'EURUSD', exchange: 'fx', side: 'LONG', capitalUsd: 100, leverage: 1, tpPercent: 0.5, slPercent: 0.2, positionNotionalUsd: 100 };
  assert.equal((await executeDemoOrder(env, order, 1.1, { uid: 'u1', now: NOW })).ok, true);
  const result = await markAllDemoPositions(env, undefined, NOW, twelveServer({ price: 1.2 }));
  assert.deepEqual([result.ok, result.closed], [true, 1]);
});
