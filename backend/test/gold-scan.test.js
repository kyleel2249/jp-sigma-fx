import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost, executeGoldSignal } from '../functions/api/strategy/gold-scan.js';

// A Wednesday (UTC): the weekday path is exercised regardless of the day the suite runs.
const WEEKDAY = Date.UTC(2026, 11, 2, 10);

test('scheduled Gold scan rejects a missing or invalid scheduler secret', async () => {
  const request = new Request('https://example.test/api/strategy/gold-scan', { method: 'POST' });
  const response = await onRequestPost({ request, env: { GOLD_SCHEDULER_TOKEN: 'x'.repeat(32) } });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized_scheduler');
});

test('scheduled Gold scan fails closed when durable D1 state is unavailable', async () => {
  const token = 'scheduler-token-'.padEnd(40, 'x');
  const request = new Request('https://example.test/api/strategy/gold-scan', {
    method: 'POST', headers: { 'x-gold-scheduler-token': token },
  });
  const response = await onRequestPost({ request, env: { GOLD_SCHEDULER_TOKEN: token } });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'strategy_state_database_unavailable');
});

test('authorised scan covers only the XAUTUSDT contract and reports the failure without ordering', async () => {
  const token = 'scheduler-token-'.padEnd(40, 'x');
  const original = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url, init) => {
    urls.push(String(url));
    assert.notEqual(init?.method, 'POST');
    return new Response(JSON.stringify({ code: '00000', data: [] }));
  };
  try {
    const db = { prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({}) }) }) };
    const request = new Request('https://example.test/api/strategy/gold-scan', { method: 'POST', headers: { 'x-gold-scheduler-token': token } });
    const response = await onRequestPost({ request, env: { GOLD_SCHEDULER_TOKEN: token, LEDGER_DB: db }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.phase, 'weekday_trading');
    assert.deepEqual(body.results.map((r) => [r.symbol, r.error]), [['XAUTUSDT', 'contract_not_verified']]);
    assert.ok(urls.some((u) => u.includes('symbol=XAUTUSDT')));
    assert.ok(urls.every((u) => !u.includes('symbol=XAUUSDT')), 'the removed XAUUSDT contract is never queried');
  } finally {
    globalThis.fetch = original;
  }
});

test('live weekday scan benches a strategy that is not in the latest weekend ranking', async () => {
  const token = 'scheduler-token-'.padEnd(40, 'x');
  const ranking = { generatedAt: WEEKDAY - 86_400_000, eligible: [{ strategyId: 'gold-breakout-retest', symbol: 'SOLUSDT', score: 1 }], benched: [] };
  const db = { prepare: () => ({ bind: () => ({ first: async () => ({ state_json: JSON.stringify(ranking) }), run: async () => ({}) }) }) };
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network expected for a benched strategy'); };
  try {
    const request = new Request('https://example.test/api/strategy/gold-scan', { method: 'POST', headers: { 'x-gold-scheduler-token': token } });
    const response = await onRequestPost({ request, env: { GOLD_SCHEDULER_TOKEN: token, LEDGER_DB: db }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.deepEqual(body.results.map((r) => [r.symbol, r.execution, r.executionReason]), [['XAUTUSDT', 'benched', 'strategy_not_among_best_ranked']]);
  } finally {
    globalThis.fetch = original;
  }
});

test('Demo scheduler scans every Gold agent against the one Bitget gold contract', async () => {
  const token = 'scheduler-token-'.padEnd(40, 'x');
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ code: '00000', data: [] }));
  try {
    const db = { prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({}), all: async () => ({ results: [] }) }), all: async () => ({ results: [] }) }) };
    const request = new Request('https://example.test/api/strategy/gold-scan', { method: 'POST', headers: { 'x-gold-scheduler-token': token, 'x-jp-execution-mode': 'demo' } });
    const response = await onRequestPost({ request, env: { GOLD_SCHEDULER_TOKEN: token, LEDGER_DB: db }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.deepEqual(body.results.map((r) => r.symbol), ['XAUTUSDT', 'XAUUSD', 'XAUAUD', 'XAUEUR', 'XAUJPY']);
    assert.ok(body.results.every((r) => r.contract === 'XAUTUSDT'), 'every agent orders the available XAUT contract');
  } finally {
    globalThis.fetch = original;
  }
});

test('a Live-configured weekend run is skipped, never switched to Demo', async () => {
  const token = 'scheduler-token-'.padEnd(40, 'x');
  const request = new Request('https://example.test/api/strategy/gold-scan', { method: 'POST', headers: { 'x-gold-scheduler-token': token, 'x-jp-execution-mode': 'live' } });
  const response = await onRequestPost({ request, env: { GOLD_SCHEDULER_TOKEN: token, LEDGER_DB: { prepare: () => ({}) }, TRADING_MODE: 'live' }, nowMs: Date.parse('2026-12-05T12:00:00Z') });
  const body = await response.json();
  assert.equal(body.mode, 'live-skipped');
  assert.deepEqual(body.results, []);
});

test('Gold scheduler stays observation-only even when legacy auto-execute flag is true', async () => {
  const writes = [];
  const db = { prepare: (sql) => ({ bind: (...args) => ({ run: async () => { writes.push({sql,args}); return {}; } }) }) };
  const original = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('Gold order route must not call the exchange'); };
  try {
    const result = await executeGoldSignal(
      { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', GOLD_AUTO_EXECUTE: 'true',
        BITGET_API_KEY: 'present', BITGET_SECRET_KEY: 'present', BITGET_API_PASSPHRASE: 'present' },
      db, { decision: 'BUY' }, { contract: 'XAUTUSDT' }, WEEKDAY, 'gold-signal-1'
    );
    assert.deepEqual(result, { status: 'signal_only', reason: 'forex_only_auto_trading_policy' });
    assert.equal(networkCalls, 0);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].args[0], 'signal_only');
    assert.equal(writes[0].args[1], 'non_forex_auto_trading_disabled');
  } finally {
    globalThis.fetch = original;
  }
});
