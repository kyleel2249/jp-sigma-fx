import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCandles, closedCandles, newestBarsAligned, INTERVAL_MS } from '../functions/_lib/feed-validation.js';
import { cooldown, recordFailure, shouldReport, resetBreakers, BREAKER } from '../functions/_lib/feed-breaker.js';
import { getFxCandles, resetFxFeed, parseTwelveData, parseAlphaVantage, providerOrder } from '../functions/_lib/fx-feed.js';
import { crossSeries, DEMO_GOLD_AGENTS, GOLD_AGENTS, goldDependencies } from '../functions/_lib/gold-breakout-retest.js';
import { onRequestGet as fxEndpoint } from '../functions/api/market/fx.js';
import { onRequestPost as goldScan } from '../functions/api/strategy/gold-scan.js';
import { DEMO_GOLD_CONTRACTS } from '../functions/_lib/trading-universe.js';

const NOW = Date.UTC(2026, 11, 2, 10, 7);          // a Wednesday, 10:07 UTC
const M15 = INTERVAL_MS['15m'], H1 = INTERVAL_MS['1h'];
const bars = (n, ms, { end = NOW, price = 1 } = {}) => {
  const last = Math.floor(end / ms) * ms - ms;      // newest CLOSED bar
  return Array.from({ length: n }, (_, i) => { const t = last - (n - 1 - i) * ms; return { t, o: price, h: price * 1.001, l: price * 0.999, c: price, v: 1 }; });
};
const twelve = (candles) => ({ status: 'ok', values: [...candles].reverse().map((b) => ({ datetime: new Date(b.t).toISOString().slice(0, 19).replace('T', ' '), open: String(b.o), high: String(b.h), low: String(b.l), close: String(b.c) })) });
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const reset = () => { resetBreakers(); resetFxFeed(); };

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

test('provider payloads are parsed oldest-first and bad payloads are refused', () => {
  const c = bars(3, H1);
  assert.deepEqual(parseTwelveData(twelve(c)).map((b) => b.t), c.map((b) => b.t));
  assert.throws(() => parseTwelveData({ status: 'error', message: 'You have run out of API credits' }), /provider_error/);
  assert.throws(() => parseTwelveData({}), /invalid_payload/);
  const av = { 'Time Series FX (60min)': { '2026-12-02 09:00:00': { '1. open': '1', '2. high': '1.1', '3. low': '0.9', '4. close': '1.05' }, '2026-12-02 08:00:00': { '1. open': '1', '2. high': '1', '3. low': '1', '4. close': '1' } } };
  assert.deepEqual(parseAlphaVantage(av, '1h').map((b) => b.c), [1, 1.05]);
  assert.throws(() => parseAlphaVantage({ Note: 'premium endpoint' }, '1h'), /provider_error/);
});

test('FX feed uses the primary provider, caches, and shares concurrent requests', async () => {
  reset();
  let calls = 0;
  const fetchImpl = async (url) => { calls += 1; assert.match(String(url), /twelvedata\.com/); return reply(twelve(bars(250, H1, { price: 0.65 }))); };
  const env = { TWELVE_DATA_API_KEY: 'k' };
  const [a, b] = await Promise.all([getFxCandles(env, 'AUDUSD', '1h', { fetchImpl, now: NOW }), getFxCandles(env, 'AUDUSD', '1h', { fetchImpl, now: NOW })]);
  assert.equal(a.ok, true); assert.equal(a.provider, 'twelve_data'); assert.equal(b.provider, 'twelve_data');
  assert.equal(calls, 1, 'concurrent callers share one upstream request');
  await getFxCandles(env, 'AUDUSD', '1h', { fetchImpl, now: NOW + 1000 });
  assert.equal(calls, 1, 'a fresh answer is served from cache');
});

test('FX feed falls back automatically when the primary fails or returns an invalid feed', async () => {
  reset();
  const av = { 'Time Series FX (15min)': Object.fromEntries(bars(60, M15, { price: 154 }).map((b) => [new Date(b.t).toISOString().slice(0, 19).replace('T', ' '), { '1. open': b.o, '2. high': b.h, '3. low': b.l, '4. close': b.c }])) };
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url).includes('twelvedata') ? 'twelve' : 'alpha');
    return String(url).includes('twelvedata') ? reply({ status: 'error', message: 'rate limit' }, 200) : reply(av);
  };
  const r = await getFxCandles({ TWELVE_DATA_API_KEY: 'a', ALPHAVANTAGE_API_KEY: 'b' }, 'USDJPY', '15m', { fetchImpl, now: NOW, limit: 60 });
  // Alpha Vantage has 60 bars, the 15m minimum is 40.
  assert.equal(r.ok, true); assert.equal(r.provider, 'alpha_vantage');
  assert.deepEqual(r.attempts.map((x) => [x.provider, x.status]), [['twelve_data', 'failed'], ['alpha_vantage', 'ok']]);
  reset();
  // A provider that answers 200 with a stale or malformed feed is rejected, then the next provider is used.
  const stale = twelve(bars(250, H1, { end: NOW - 20 * 3600_000 }));
  const f2 = async (url) => String(url).includes('twelvedata') ? reply(stale) : reply({ Information: 'premium endpoint' });
  const r2 = await getFxCandles({ TWELVE_DATA_API_KEY: 'a', ALPHAVANTAGE_API_KEY: 'b' }, 'EURUSD', '1h', { fetchImpl: f2, now: NOW });
  assert.equal(r2.ok, false); assert.equal(r2.status, 'data_unavailable');
  assert.match(r2.attempts[0].reason, /rejected:stale_feed/);
  assert.match(r2.attempts[1].reason, /provider_error/);
});

test('with no configured provider the FX feed says data_unavailable and makes no request', async () => {
  reset();
  let calls = 0;
  const r = await getFxCandles({}, 'AUDUSD', '15m', { fetchImpl: async () => { calls += 1; return reply({}); }, now: NOW });
  assert.equal(r.ok, false); assert.equal(r.status, 'data_unavailable');
  assert.deepEqual(r.attempts.map((x) => x.status), ['not_configured', 'not_configured']);
  assert.equal(calls, 0);
  assert.deepEqual(providerOrder({ FX_PROVIDER_ORDER: 'alpha_vantage,bogus,twelve_data' }), ['alpha_vantage', 'twelve_data']);
});

test('a failing provider is not requested again during its cooldown', async () => {
  reset();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return reply({}, 500); };
  const env = { TWELVE_DATA_API_KEY: 'a' };
  for (let i = 0; i < 50; i++) await getFxCandles(env, 'AUDUSD', '15m', { fetchImpl, now: NOW + i * 100 });
  assert.equal(calls, 1, 'fifty scans caused one upstream request');
  const last = await getFxCandles(env, 'AUDUSD', '15m', { fetchImpl, now: NOW + 5000 });
  assert.equal(last.attempts[0].status, 'cooling_down');
});

test('the FX endpoint validates input and answers 503 data_unavailable instead of an empty success', async () => {
  reset();
  const ask = (q, env = {}, fetchImpl) => fxEndpoint({ request: new Request(`https://x/api/market/fx?${q}`), env, fetchImpl });
  assert.equal((await ask('pair=BTCUSD')).status, 400);
  assert.equal((await ask('pair=AUDUSD&interval=2m')).status, 400);
  const down = await ask('pair=AUDUSD&interval=15m');
  assert.equal(down.status, 503);
  const body = await down.json();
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

test('every Gold agent is audited: only XAUTUSDT is ever requested from Bitget', () => {
  for (const agent of DEMO_GOLD_AGENTS) {
    assert.equal(agent.contract, 'XAUTUSDT', agent.id);
    assert.deepEqual(goldDependencies(agent).bitget, ['XAUTUSDT'], agent.id);
  }
  assert.deepEqual(DEMO_GOLD_AGENTS.map((a) => goldDependencies(a).fx.join()), ['', 'XAUUSD', 'AUDUSD', 'EURUSD', 'USDJPY']);
  assert.deepEqual(GOLD_AGENTS.map((a) => a.id), ['gold-xautusdt'], 'Live stays Tether Gold only');
  assert.deepEqual([...DEMO_GOLD_CONTRACTS], ['XAUTUSDT']);
  assert.ok(DEMO_GOLD_AGENTS.filter((a) => a.source.type === 'cross').every((a) => a.orders === false));
});

const demoScan = async (env, fetchImpl, nowMs) => {
  const token = 'scheduler-token-'.padEnd(40, 'x');
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const db = { prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({}), all: async () => ({ results: [] }) }), all: async () => ({ results: [] }) }) };
    const request = new Request('https://x/api/strategy/gold-scan', { method: 'POST', headers: { 'x-gold-scheduler-token': token, 'x-jp-execution-mode': 'demo' } });
    return await (await goldScan({ request, env: { GOLD_SCHEDULER_TOKEN: token, LEDGER_DB: db, ...env }, nowMs })).json();
  } finally { globalThis.fetch = original; }
};

test('an unavailable feed is data_unavailable, never NO_TRADE, and repeats are not re-requested or re-reported', async () => {
  reset();
  const urls = [];
  const dead = async (url) => { urls.push(String(url)); return new Response(JSON.stringify({ code: '40404', msg: 'not found', data: [] }), { status: 200 }); };
  const first = await demoScan({}, dead, NOW);
  assert.ok(first.results.every((r) => r.dataStatus === 'data_unavailable' && r.decision === undefined), 'no agent reports a trading decision without data');
  assert.equal(first.dataHealth.agentsWithoutData.length, 5);
  assert.ok(urls.every((u) => !/XAUUSDT|AUDUSD|EURUSD|USDJPY/.test(u)), 'no unavailable symbol is requested from Bitget');
  const before = urls.length;
  for (let i = 1; i <= 100; i++) await demoScan({}, dead, NOW + i * 100);
  assert.equal(urls.length, before, 'one hundred more scans during the cooldown made no requests');
  const cooled = await demoScan({}, dead, NOW + 200);
  assert.ok(cooled.results.every((r) => r.coolingDown === true));
});

test('a healthy feed with no setup is reported as NO_TRADE with data ok (a real absence of opportunity)', async () => {
  reset();
  const m15 = bars(220, M15, { price: 4000 }), h1 = bars(400, H1, { price: 4000 });
  const bitget = async (url) => {
    const u = String(url);
    if (u.includes('/contracts')) return new Response(JSON.stringify({ code: '00000', data: [{ symbol: 'XAUTUSDT', symbolStatus: 'normal' }] }));
    if (u.includes('/candles')) {
      const series = u.includes('granularity=15m') ? m15 : h1;
      return new Response(JSON.stringify({ code: '00000', data: series.map((b) => [String(b.t), String(b.o), String(b.h), String(b.l), String(b.c), '1', '1']) }));
    }
    return new Response(JSON.stringify({ code: '00000', data: [{ lastPr: '4000' }] }));
  };
  const out = await demoScan({}, bitget, NOW);
  const xaut = out.results.find((r) => r.agentId === 'gold-xautusdt');
  assert.equal(xaut.dataStatus, 'ok');
  assert.equal(xaut.error, undefined);
  assert.equal(xaut.decision, 'NO_TRADE');
  const spot = out.results.find((r) => r.agentId === 'gold-xauusd');
  assert.equal(spot.dataStatus, 'data_unavailable'); assert.equal(spot.error, 'fx_data_unavailable');
  assert.ok(out.dataHealth.agentsWithoutData.every((a) => a.agentId !== 'gold-xautusdt'));
});

import { onRequestGet as feedsEndpoint } from '../functions/api/market/feeds.js';
import { fxFeedHealth } from '../functions/_lib/fx-feed.js';

test('feed health reports blocked agents up front and cooling feeds without calling any provider', async () => {
  reset();
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { calls += 1; return reply({}); };
  try {
    const body = await (await feedsEndpoint({ request: new Request('https://x/api/market/feeds'), env: {} })).json();
    assert.equal(calls, 0, 'health makes no provider requests');
    assert.deepEqual(body.bitgetSymbols, ['XAUTUSDT']);
    assert.equal(body.fx.anyProviderConfigured, false);
    const by = Object.fromEntries(body.agents.map((a) => [a.agentId, a.state]));
    assert.equal(by['gold-xautusdt'], 'ready_to_scan');
    assert.equal(by['gold-xauaud'], 'blocked_no_provider');
    recordFailure('gold:gold-xauaud', 'fx_data_unavailable');
    const after = await (await feedsEndpoint({ request: new Request('https://x/api/market/feeds'), env: { TWELVE_DATA_API_KEY: 'k' } })).json();
    const aud = after.agents.find((a) => a.agentId === 'gold-xauaud');
    assert.equal(aud.state, 'data_unavailable'); assert.equal(aud.reason, 'fx_data_unavailable'); assert.ok(aud.retryInMs > 0);
    assert.equal(after.agents.find((a) => a.agentId === 'gold-xaueur').state, 'ready_to_scan');
    assert.equal(fxFeedHealth({ TWELVE_DATA_API_KEY: 'k' }).providers[0].configured, true);
  } finally { globalThis.fetch = original; }
});
