import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/api/strategy/gold-scan.js';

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
    const response = await onRequestPost({ request, env: { GOLD_SCHEDULER_TOKEN: token, LEDGER_DB: db } });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.deepEqual(body.results.map((r) => [r.symbol, r.error]), [['XAUTUSDT', 'contract_not_verified']]);
    assert.ok(urls.some((u) => u.includes('symbol=XAUTUSDT')));
    assert.ok(urls.every((u) => !u.includes('symbol=XAUUSDT')), 'the removed XAUUSDT contract is never queried');
  } finally {
    globalThis.fetch = original;
  }
});
