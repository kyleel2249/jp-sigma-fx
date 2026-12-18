import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost, recordRetestSignal } from '../functions/api/strategy/fx-scan.js';
import { resetBreakers } from '../functions/_lib/feed-breaker.js';

// A Wednesday (UTC): the weekday path is exercised regardless of the day the suite runs.
const WEEKDAY = Date.UTC(2026, 11, 2, 10);

// The scan analyses only pairs an account has selected. These helpers stand in for the saved selections.
const ALL_SELECTED = ['EURUSDUSDT', 'GBPUSDUSDT', 'USDJPYUSDT', 'USDBRLUSDT', 'EURGBPUSDT', 'EURJPYUSDT'];
const dbWithSelection = (symbols) => ({
  prepare: () => ({
    bind: () => ({ first: async () => null, run: async () => ({}) }),
    all: async () => ({ results: symbols.length ? [{ symbols_json: JSON.stringify(symbols) }] : [] }),
  }),
});

test('scheduled FX scan needs no scheduler token and ignores a legacy token header', async () => {
  for (const headers of [undefined, { 'x-gold-scheduler-token': 'wrong' }]) {
    const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST', headers });
    const response = await onRequestPost({ request, env: {} });
    // It gets past the (removed) token check and stops only because durable state is missing.
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'strategy_state_database_unavailable');
  }
});

test('scheduled FX scan fails closed when durable D1 state is unavailable', async () => {
  const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
  const response = await onRequestPost({ request, env: {} });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'strategy_state_database_unavailable');
});

test('a weekday scan reads only FX contracts and never posts to the exchange', async () => {
  const original = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url, init) => {
    urls.push(String(url));
    assert.notEqual(init?.method, 'POST');
    return new Response(JSON.stringify({ code: '00000', data: [] }));
  };
  try {
    const db = dbWithSelection(ALL_SELECTED);
    const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
    const response = await onRequestPost({ request, env: { LEDGER_DB: db }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.deepEqual(body.results.map((r) => r.symbol), ['EURUSD', 'GBPUSD', 'USDJPY', 'USDBRL', 'EURGBP', 'EURJPY']);
    assert.equal(body.mode, 'observation');
    assert.ok(urls.length > 0);
    for (const url of urls) assert.doesNotMatch(url, /XAU|BTC|SOL/);
  } finally {
    globalThis.fetch = original;
  }
});

test('nothing is scanned over the FX weekend', async () => {
  const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST', headers: { 'x-jp-execution-mode': 'live' } });
  const response = await onRequestPost({ request, env: { LEDGER_DB: { prepare: () => ({}) }, TRADING_MODE: 'live' }, nowMs: Date.parse('2026-12-05T12:00:00Z') });
  const body = await response.json();
  assert.equal(body.reason, 'fx_market_closed_weekend');
  assert.deepEqual(body.results, []);
});

test('retest agents stay observation-only even when legacy auto-execute flag is true', async () => {
  const writes = [];
  const db = { prepare: (sql) => ({ bind: (...args) => ({ run: async () => { writes.push({sql,args}); return {}; } }) }) };
  const original = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('retest scan must not call the exchange'); };
  try {
    const result = await recordRetestSignal(
      { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', GOLD_AUTO_EXECUTE: 'true',
        BITGET_API_KEY: 'present', BITGET_SECRET_KEY: 'present', BITGET_API_PASSPHRASE: 'present' },
      db, { decision: 'BUY' }, { contract: 'EURUSDUSDT' }, WEEKDAY, 'gold-signal-1'
    );
    assert.deepEqual(result, { status: 'signal_only', reason: 'observation_only' });
    assert.equal(networkCalls, 0);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].args[0], 'signal_only');
    assert.equal(writes[0].args[1], 'retest_agents_are_observation_only');
  } finally {
    globalThis.fetch = original;
  }
});

test('a scan with one selected pair requests market data for that pair only', async () => {
  resetBreakers();
  const original = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url, init) => {
    urls.push(String(url));
    assert.notEqual(init?.method, 'POST');
    return new Response(JSON.stringify({ code: '00000', data: [] }));
  };
  try {
    const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
    const response = await onRequestPost({ request, env: { LEDGER_DB: dbWithSelection(['EURUSDUSDT']) }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.deepEqual(body.results.map((r) => r.symbol), ['EURUSD']);
    assert.ok(urls.length > 0);
    for (const url of urls) assert.doesNotMatch(url, /GBPUSD|USDJPY|USDBRL|EURGBP|EURJPY/, `unselected pair requested: ${url}`);
  } finally {
    globalThis.fetch = original;
  }
});

test('a cross pair is not scanned just because its underlying legs are selected', async () => {
  resetBreakers();
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ code: '00000', data: [] }));
  try {
    const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
    const response = await onRequestPost({ request, env: { LEDGER_DB: dbWithSelection(['EURUSDUSDT', 'GBPUSDUSDT', 'USDJPYUSDT']) }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.deepEqual(body.results.map((r) => r.symbol), ['EURUSD', 'GBPUSD', 'USDJPY']);
  } finally {
    globalThis.fetch = original;
  }
});

test('an empty selection scans nothing and requests no market data', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response('{}'); };
  try {
    const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
    const response = await onRequestPost({ request, env: { LEDGER_DB: dbWithSelection([]) }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.deepEqual(body.results, []);
    assert.equal(body.reason, 'no_selected_pairs_to_scan');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});
