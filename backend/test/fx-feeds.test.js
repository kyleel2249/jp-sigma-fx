import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCandles, closedCandles, newestBarsAligned, INTERVAL_MS } from '../functions/_lib/feed-validation.js';
import { cooldown, recordFailure, shouldReport, resetBreakers, BREAKER } from '../functions/_lib/feed-breaker.js';
import { getFxCandles, resetFxFeed, providerOrder, fxPairSpec, canonicalFxPair, BITGET_PROVIDER, PRICE_BASIS } from '../functions/_lib/fx-feed.js';
import { crossSeries, ALL_RETEST_AGENTS, FX_RETEST_AGENTS, retestDependencies } from '../functions/_lib/fx-break-retest.js';
import { onRequestGet as fxEndpoint } from '../functions/api/market/fx.js';
import { onRequestPost as goldScan } from '../functions/api/strategy/fx-scan.js';

const NOW = Date.UTC(2026, 11, 2, 10, 7);          // a Wednesday, 10:07 UTC
const M15 = INTERVAL_MS['15m'], H1 = INTERVAL_MS['1h'];
const bars = (n, ms, { end = NOW, price = 1 } = {}) => {
  const last = Math.floor(end / ms) * ms - ms;      // newest CLOSED bar
  return Array.from({ length: n }, (_, i) => { const t = last - (n - 1 - i) * ms; return { t, o: price, h: price * 1.001, l: price * 0.999, c: price, v: 1 }; });
};
// Bitget returns [openTime, open, high, low, close, baseVolume, quoteVolume] rows.
const bitget = (candles) => ({ code: '00000', msg: 'success', data: [...candles].reverse().map((b) => [String(b.t), String(b.o), String(b.h), String(b.l), String(b.c), String(b.v), String(b.v * b.c)]) });
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const reset = () => { resetBreakers(); resetFxFeed(); };
/** A Bitget stand-in: the latest-candles endpoint answers with `candles`, history pages are empty. */
const bitgetServer = (candles, seen = []) => async (url) => {
  seen.push(String(url));
  return /history-candles/.test(String(url)) ? reply({ code: '00000', msg: 'success', data: [] }) : reply(bitget(candles));
};
const latestCalls = (seen) => seen.filter((u) => !/history-candles/.test(u)).length;

test('pairs map onto the Bitget USDT perpetual that is executed', () => {
  assert.equal(fxPairSpec('GBPUSD').bitget, 'GBPUSDUSDT');
  assert.equal(fxPairSpec('GBPUSDUSDT').bitget, 'GBPUSDUSDT');
  assert.equal(fxPairSpec('GBPUSDT').bitget, 'GBPUSDUSDT');
  assert.equal(canonicalFxPair('GBPUSD.s'), 'GBPUSD');
  assert.equal(fxPairSpec('BTCUSD'), null);
  assert.deepEqual(providerOrder({ FX_PROVIDER_ORDER: 'twelve_data,alpha_vantage' }), [BITGET_PROVIDER]);
});

test('validateCandles rejects every kind of bad feed with a specific reason', () => {
  const good = bars(50, M15);
  assert.equal(validateCandles(good, { interval: '15m', minBars: 40, now: NOW }).ok, true);
  const reason = (c, o = {}) => validateCandles(c, { interval: '15m', minBars: 40, now: NOW, ...o }).reason;
  assert.equal(reason([]), 'no_candles');
  assert.equal(reason(good.slice(0, 10)), 'insufficient_history');
  assert.equal(reason(bars(50, M15, { end: NOW - 6 * 3600_000 })), 'stale_feed');
  assert.equal(reason([...good.slice(0, 5), { ...good[5], o: NaN }, ...good.slice(6)]), 'non_numeric_candle');
  assert.equal(reason([...good.slice(0, 5), { ...good[5], c: -1 }, ...good.slice(6)]), 'non_positive_price');
  assert.equal(reason([...good.slice(0, 5), { ...good[5], h: good[5].o * 0.5 }, ...good.slice(6)]), 'inconsistent_ohlc');
  assert.equal(reason([...good.slice(0, 5), good[4], ...good.slice(6)]), 'unordered_or_duplicate_timestamps');
  assert.equal(validateCandles(good, { interval: '7m', now: NOW }).reason, 'unsupported_interval');
});

test('closed-bar filtering never lets a forming bar through, and alignment needs the same newest bar', () => {
  const all = [...bars(5, M15), { t: Math.floor(NOW / M15) * M15, o: 1, h: 1, l: 1, c: 1, v: 0 }];
  assert.equal(closedCandles(all, '15m', NOW).length, 5);
  assert.equal(newestBarsAligned(bars(5, M15), bars(5, M15)), true);
  assert.equal(newestBarsAligned(bars(5, M15), bars(5, M15, { end: NOW - M15 })), false);
});

test('breaker backs off exponentially and reports a failing feed once per streak', () => {
  reset();
  assert.equal(cooldown('k', NOW), null);
  recordFailure('k', 'http_500', NOW);
  assert.equal(cooldown('k', NOW + 1000).reason, 'http_500');
  assert.equal(cooldown('k', NOW + BREAKER.baseMs + 1), null);
  recordFailure('k', 'http_500', NOW + 40_000);
  assert.ok(cooldown('k', NOW + 40_000 + BREAKER.baseMs + 1) !== null, 'second failure waits longer');
  const first = shouldReport('k', NOW);
  assert.deepEqual([first.report, first.suppressed], [true, 0]);
  for (let i = 0; i < 500; i++) assert.equal(shouldReport('k', NOW + 1000 + i).report, false);
  const later = shouldReport('k', NOW + BREAKER.reportEveryMs + 5);
  assert.deepEqual([later.report, later.suppressed], [true, 500]);
});

test('Bitget candles are returned oldest-first on the perpetual price basis', async () => {
  reset();
  const c = bars(250, H1, { price: 1.3 });
  const r = await getFxCandles({}, 'GBPUSD', '1h', { fetchImpl: bitgetServer(c), now: NOW, limit: 100 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.candles.map((b) => b.t), c.slice(-100).map((b) => b.t));
  assert.equal(r.priceBasis, PRICE_BASIS);
});

test('FX feed reads the Bitget perpetual, caches, and shares concurrent requests', async () => {
  reset();
  const seen = [];
  const fetchImpl = bitgetServer(bars(250, H1, { price: 0.65 }), seen);
  const [a, b] = await Promise.all([getFxCandles({}, 'AUDUSD', '1h', { fetchImpl, now: NOW }), getFxCandles({}, 'AUDUSD', '1h', { fetchImpl, now: NOW })]);
  assert.equal(a.ok, true); assert.equal(a.provider, BITGET_PROVIDER); assert.equal(b.provider, BITGET_PROVIDER);
  assert.match(seen[0], /^https:\/\/api\.bitget\.com\/api\/v2\/mix\/market\/candles\?symbol=AUDUSDUSDT&productType=USDT-FUTURES&granularity=1H/);
  assert.equal(latestCalls(seen), 1, 'concurrent callers share one upstream request');
  await getFxCandles({}, 'AUDUSD', '1h', { fetchImpl, now: NOW + 1000 });
  assert.equal(latestCalls(seen), 1, 'a fresh answer is served from cache');
});

test('a stale or malformed Bitget feed is rejected and reported as data_unavailable', async () => {
  reset();
  const stale = bitget(bars(250, H1, { end: NOW - 20 * 3600_000 }));
  const r = await getFxCandles({}, 'EURUSD', '1h', { fetchImpl: async (url) => (/history-candles/.test(String(url)) ? reply({ code: '00000', data: [] }) : reply(stale)), now: NOW });
  assert.equal(r.ok, false); assert.equal(r.status, 'data_unavailable');
  assert.match(r.attempts[0].reason, /rejected:stale_feed/);
  reset();
  const bad = await getFxCandles({}, 'EURUSD', '1h', { fetchImpl: async () => reply({ code: '40001', msg: 'request failed' }), now: NOW });
  assert.equal(bad.ok, false); assert.equal(bad.status, 'data_unavailable');
  assert.match(bad.attempts[0].reason, /provider_error/);
});

test('an unsupported pair or interval is refused without any request', async () => {
  reset();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return reply({}); };
  assert.equal((await getFxCandles({}, 'BTCUSD', '15m', { fetchImpl, now: NOW })).status, 'unsupported_pair');
  assert.equal((await getFxCandles({}, 'AUDUSD', '2m', { fetchImpl, now: NOW })).status, 'unsupported_interval');
  assert.equal(calls, 0);
});

test('a contract Bitget does not list is held per feed and not requested again', async () => {
  reset();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return reply({ code: '40309', msg: 'The symbol has been removed' }); };
  const first = await getFxCandles({}, 'AUDCAD', '1h', { fetchImpl, now: NOW });
  assert.equal(first.ok, false);
  const second = await getFxCandles({}, 'AUDCAD', '1h', { fetchImpl, now: NOW + 1000 });
  assert.equal(second.attempts[0].status, 'cooling_down');
  assert.equal(calls, 1);
});

test('a failing provider is not requested again during its cooldown', async () => {
  reset();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return reply({}, 500); };
  for (let i = 0; i < 50; i++) await getFxCandles({}, 'AUDUSD', '15m', { fetchImpl, now: NOW + i * 100 });
  assert.equal(calls, 1, 'fifty scans caused one upstream request');
  const last = await getFxCandles({}, 'AUDUSD', '15m', { fetchImpl, now: NOW + 5000 });
  assert.equal(last.attempts[0].status, 'cooling_down');
});

test('the FX endpoint validates input and answers 503 data_unavailable instead of an empty success', async () => {
  reset();
  const down = async () => reply({}, 503);
  const ask = (q, env = {}, fetchImpl = down) => fxEndpoint({ request: new Request(`https://x/api/market/fx?${q}`), env, fetchImpl });
  assert.equal((await ask('pair=BTCUSD')).status, 400);
  assert.equal((await ask('pair=AUDUSD&interval=2m')).status, 400);
  const unavailable = await ask('pair=AUDUSD&interval=15m');
  assert.equal(unavailable.status, 503);
  const body = await unavailable.json();
  assert.equal(body.ok, false); assert.equal(body.status, 'data_unavailable'); assert.equal(body.candles, undefined);
});

test('cross series combines gold with the currency rate on identical bar times only', () => {
  const gold = bars(5, M15, { price: 4000 });
  const fx = bars(5, M15, { price: 0.5 }).slice(1);          // one gold bar has no FX bar
  const aud = crossSeries(gold, fx, 'divide');
  assert.equal(aud.length, 4);
  assert.equal(aud[0].c, 8000);
  const jpy = crossSeries(gold, bars(5, M15, { price: 150 }), 'multiply');
  assert.equal(jpy[0].c, 600000);
  assert.ok(jpy.every((b) => b.h >= Math.max(b.o, b.c) && b.l <= Math.min(b.o, b.c)));
});

test('every retest agent is audited: only FX contracts are requested from Bitget', () => {
  for (const agent of ALL_RETEST_AGENTS) assert.match(agent.contract, /^GBPUSDUSDT$/, agent.id);
  assert.deepEqual(ALL_RETEST_AGENTS.map((a) => retestDependencies(a).fx.join()), ['']);
  assert.ok(ALL_RETEST_AGENTS.every((a) => a.source.type === 'bitget' && a.orders === true));
});

const fxScan = async (env, fetchImpl, nowMs) => {
  const token = 'scheduler-token-'.padEnd(40, 'x');
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    // Every agent's pair is selected here: the scan analyses selected pairs only.
    const selected = JSON.stringify(['EURUSDUSDT', 'GBPUSDUSDT', 'USDJPYUSDT', 'USDBRLUSDT', 'EURGBPUSDT', 'EURJPYUSDT']);
    const db = { prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({}), all: async () => ({ results: [] }) }), all: async () => ({ results: [{ symbols_json: selected }] }) }) };
    const request = new Request('https://x/api/strategy/fx-scan', { method: 'POST', headers: { 'x-gold-scheduler-token': token } });
    return await (await goldScan({ request, env: { GOLD_SCHEDULER_TOKEN: token, LEDGER_DB: db, ...env }, nowMs })).json();
  } finally { globalThis.fetch = original; }
};

test('the legacy FX retest scanner is disabled and makes no market-data requests', async () => {
  reset();
  let calls = 0;
  const noFetch = async () => { calls++; throw new Error('retired scanner must not fetch'); };
  const out = await fxScan({}, noFetch, NOW);
  assert.equal(out.results.length, 0);
  assert.equal(out.reason, 'dedicated_mtf_strategy_only');
  assert.deepEqual(out.selectedPairs, ['GBPUSDUSDT']);
  assert.equal(calls, 0);
});

import { onRequestGet as feedsEndpoint } from '../functions/api/market/feeds.js';
import { fxFeedHealth } from '../functions/_lib/fx-feed.js';

test('feed health reports the Bitget provider and cooling feeds without calling any provider', async () => {
  reset();
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { calls += 1; return reply({}); };
  try {
    const body = await (await feedsEndpoint({ request: new Request('https://x/api/market/feeds'), env: {} })).json();
    assert.equal(calls, 0, 'health makes no provider requests');
    assert.deepEqual(body.bitgetSymbols, ['GBPUSDUSDT']);
    assert.equal(body.referenceSymbols, undefined, 'there is no second price reference');
    assert.deepEqual(body.agents, []);
    assert.equal(body.retiredAgentCount, 0);
    assert.equal(body.fx.anyProviderConfigured, true);
    assert.equal(body.fx.priceBasis, PRICE_BASIS);
    assert.deepEqual(body.fx.providers.map((p) => p.name), [BITGET_PROVIDER]);
    assert.equal(fxFeedHealth({}).providers.length, 1);
    assert.equal(fxFeedHealth({}).providers[0].configured, true);
  } finally { globalThis.fetch = original; }
});
