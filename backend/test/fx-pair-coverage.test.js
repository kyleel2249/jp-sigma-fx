import test from 'node:test';
import assert from 'node:assert/strict';
import { INTERVAL_MS } from '../functions/_lib/feed-validation.js';
import { resetBreakers } from '../functions/_lib/feed-breaker.js';
import { canonicalFxPair, fxPairSpec, getFxCandles, resetFxFeed, fxFeedHealth } from '../functions/_lib/fx-feed.js';
import { classifyFailure } from '../functions/_lib/fx-provider-policy.js';
import { toMarketSymbol } from '../functions/_lib/trading-universe.js';
import { correlatedMarkets } from '../functions/_lib/session-intelligence.js';
import { onRequestGet as fxEndpoint } from '../functions/api/market/fx.js';

const NOW = Date.UTC(2026, 11, 2, 10, 7);   // Wednesday 10:07 UTC
const M5 = INTERVAL_MS['5m'];
const reset = () => { resetBreakers(); resetFxFeed(); };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const stamp = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ');
const key = { TWELVE_DATA_API_KEY: 'secretkey123' };

/** Twelve Data stand-in that records which symbols were asked for and can refuse chosen ones. */
function twelveServer({ refuse = [], refuseWith } = {}) {
  const server = async (url) => {
    const q = new URL(url).searchParams;
    const symbol = q.get('symbol');
    server.symbols.push(symbol);
    if (refuse.includes(symbol)) return reply(refuseWith || { code: 400, status: 'error', message: `**symbol** not found: ${symbol}, please specify it correctly according to API Documentation.` }, 200);
    const size = Number(q.get('outputsize'));
    const newest = Math.floor(NOW / M5) * M5;
    return reply({ status: 'ok', values: Array.from({ length: size }, (_, i) => ({ datetime: stamp(newest - i * M5), open: '1.1', high: '1.101', low: '1.099', close: '1.1' })) });
  };
  server.symbols = [];
  return server;
}

test('every way a selected pair is written resolves to one Twelve Data pair', () => {
  for (const written of ['EURCHF', 'eurchf', 'EUR/CHF', 'EURCHF.s', 'EURCHF.pro']) assert.equal(canonicalFxPair(written), 'EURCHF', written);
  assert.equal(canonicalFxPair('GBPUSDUSDT'), 'GBPUSD');
  assert.equal(canonicalFxPair('GBPUSDT'), 'GBPUSD');
  assert.equal(canonicalFxPair('USDBRLUSDT'), 'USDBRL');
  assert.deepEqual(fxPairSpec('AUDCAD.s'), { twelve: 'AUD/CAD', av: ['AUD', 'CAD'] });
  assert.deepEqual(fxPairSpec('CHFSEK.s'), { twelve: 'CHF/SEK', av: ['CHF', 'SEK'] });
});

test('things that are not a pair of two different currencies are refused', () => {
  for (const bad of ['', null, 'BTCUSDT', 'EURUSDUSDTX', 'EUREUR', 'XAUUSD', 'ABCDEF', 'EUR/US', 'EURUSD/EUR']) assert.equal(canonicalFxPair(bad), null, String(bad));
  assert.equal(fxPairSpec('BTCUSDT'), null);
});

test('a selected pair outside the old fixed list is fetched from Twelve Data under its own symbol', async () => {
  reset();
  const server = twelveServer();
  const r = await getFxCandles(key, 'EURCHF.s', '5m', { limit: 80, now: NOW, fetchImpl: server });
  assert.equal(r.ok, true, JSON.stringify(r.attempts));
  assert.equal(r.pair, 'EURCHF');
  assert.equal(r.provider, 'twelve_data');
  assert.deepEqual(server.symbols, ['EUR/CHF']);
  // The same pair written another way is the same feed: no second upstream request.
  const again = await getFxCandles(key, 'EUR/CHF', '5m', { limit: 80, now: NOW + 1000, fetchImpl: server });
  assert.equal(again.ok, true);
  assert.equal(server.symbols.length, 1);
});

test('a pair that is not a currency pair never reaches the provider', async () => {
  reset();
  const server = twelveServer();
  const r = await getFxCandles(key, 'BTCUSDT', '5m', { now: NOW, fetchImpl: server });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'unsupported_pair');
  assert.equal(server.symbols.length, 0);
});

test('a pair Twelve Data does not list is held for that pair only and never blocks the provider', async () => {
  reset();
  const server = twelveServer({ refuse: ['AED/AFN'] });
  const bad = await getFxCandles(key, 'AEDAFN', '5m', { now: NOW, fetchImpl: server });
  assert.equal(bad.ok, false);
  assert.equal(bad.attempts.find((a) => a.provider === 'twelve_data').status, 'failed');
  const held = await getFxCandles(key, 'AEDAFN', '5m', { now: NOW + 60_000, fetchImpl: server });
  assert.equal(held.attempts.find((a) => a.provider === 'twelve_data').status, 'cooling_down');
  assert.equal(server.symbols.filter((s) => s === 'AED/AFN').length, 1);
  // Every other pair keeps working, and the provider's measured health is untouched.
  const good = await getFxCandles(key, 'EURGBP', '5m', { now: NOW + 70_000, fetchImpl: server });
  assert.equal(good.ok, true, JSON.stringify(good.attempts));
  const health = fxFeedHealth(key, NOW + 70_000).providers.find((p) => p.name === 'twelve_data');
  assert.equal(health.held, undefined);
  assert.equal(health.health.successRate, 1);
});

test('a plan restriction on one symbol is a symbol-level hold, not an authentication failure', () => {
  const plan = classifyFailure('provider_error:**symbol** is available starting with Grow plan', 403, NOW);
  assert.equal(plan.scope, 'symbol');
  assert.equal(plan.kind, 'unsupported_symbol');
  assert.equal(classifyFailure('provider_error:**apikey** parameter is incorrect or not specified', 401, NOW).scope, 'provider');
  assert.equal(classifyFailure('provider_error:You have run out of API credits for the day', 429, NOW).kind, 'daily_quota');
});

test('the endpoint serves any valid pair and says what a bad one must look like', async () => {
  reset();
  // The endpoint reads the real clock, so only the pair handling is asserted here: it is accepted and reported canonically.
  const server = twelveServer();
  const accepted = await fxEndpoint({ request: new Request('https://x.test/api/market/fx?pair=EURCHF.s&interval=5m&limit=80'), env: key, fetchImpl: server });
  assert.notEqual(accepted.status, 400);
  assert.equal((await accepted.json()).pair, 'EURCHF');
  assert.deepEqual(server.symbols, ['EUR/CHF']);
  const bad = await fxEndpoint({ request: new Request('https://x.test/api/market/fx?pair=BTCUSDT&interval=5m'), env: key });
  assert.equal(bad.status, 400);
});

test('Twelve Data market symbols come from perpetuals, spot codes and suffixed CFD symbols alike', () => {
  assert.equal(toMarketSymbol('AUDCAD.s'), 'AUD/CAD');
  assert.equal(toMarketSymbol('AUDCAD'), 'AUD/CAD');
  assert.equal(toMarketSymbol('AUD/CAD'), 'AUD/CAD');
  assert.equal(toMarketSymbol('USDJPYUSDT'), 'USD/JPY');
  assert.equal(toMarketSymbol('GBPUSDT'), 'GBP/USD');
  assert.equal(toMarketSymbol('BTCUSDT'), null);
  assert.equal(toMarketSymbol('not a symbol'), null);
});

test('market context covers every selected pair, within the minute budget', async () => {
  reset();
  const original = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const symbol = new URL(url).searchParams.get('symbol');
    asked.push(symbol);
    const values = Array.from({ length: 35 }, (_, i) => ({ datetime: new Date(Date.now() - i * 86400000).toISOString().slice(0, 10), open: '1', high: '1.01', low: '0.99', close: String(1 + (35 - i) * 0.001) }));
    return reply({ status: 'ok', values });
  };
  try {
    const env = { TWELVE_DATA_API_KEY: 'td-coverage-test', FX_TWELVE_DATA_RPM: '0' };
    const picked = ['AUDCAD.s', 'EURCHF.s', 'GBPJPY.s', 'EURGBP.s', 'NZDJPY.s', 'USDBRLUSDT', 'BTCUSDT'];
    const result = await correlatedMarkets(env, picked);
    const symbols = result.instruments.map((x) => x.symbol);
    for (const wanted of ['AUD/CAD', 'EUR/CHF', 'GBP/JPY', 'EUR/GBP', 'NZD/JPY', 'USD/BRL']) assert.ok(symbols.includes(wanted), `${wanted} in ${symbols}`);
    assert.equal(symbols.includes('BTC/USD'), false);
    assert.equal(result.instruments.find((x) => x.symbol === 'EUR/CHF').status, 'ok');
  } finally { globalThis.fetch = original; }
});

test('extra pairs wait for budget instead of pushing the allowance over its limit', async () => {
  reset();
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    const values = Array.from({ length: 35 }, (_, i) => ({ datetime: new Date(Date.now() - i * 86400000).toISOString().slice(0, 10), open: '1', high: '1.01', low: '0.99', close: String(1 + (35 - i) * 0.001) }));
    return reply({ status: 'ok', values });
  };
  try {
    const env = { TWELVE_DATA_API_KEY: 'td-budget-test', FX_TWELVE_DATA_RPM: '8' };
    const result = await correlatedMarkets(env, ['CHFSEK.s', 'NOKSEK.s', 'EURNOK.s']);
    const extras = result.instruments.filter((x) => ['CHF/SEK', 'NOK/SEK', 'EUR/NOK'].includes(x.symbol));
    assert.ok(calls <= 8, `${calls} requests in one minute`);
    assert.ok(extras.some((x) => x.status === 'deferred'), JSON.stringify(extras.map((x) => [x.symbol, x.status])));
  } finally { globalThis.fetch = original; }
});
