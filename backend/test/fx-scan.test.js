import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost, recordRetestSignal } from '../functions/api/strategy/fx-scan.js';

const WEEKDAY = Date.UTC(2026, 11, 2, 10);
const db = { prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({}) }) }) };

test('legacy retest scanner requires durable state before returning its disabled status', async () => {
  const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
  const response = await onRequestPost({ request, env: {} });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'strategy_state_database_unavailable');
});

test('legacy 15m/1h retest scanner is disabled without market-data requests', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('disabled scanner must not fetch market data'); };
  try {
    const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
    const response = await onRequestPost({ request, env: { LEDGER_DB: db }, nowMs: WEEKDAY });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.mode, 'disabled');
    assert.equal(body.reason, 'dedicated_mtf_strategy_only');
    assert.deepEqual(body.selectedPairs, ['GBPUSDUSDT', 'XAUUSDT']);
    assert.deepEqual(body.results, []);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test('the legacy scanner performs no work on weekends', async () => {
  const request = new Request('https://example.test/api/strategy/fx-scan', { method: 'POST' });
  const response = await onRequestPost({ request, env: { LEDGER_DB: db }, nowMs: Date.parse('2026-12-05T12:00:00Z') });
  const body = await response.json();
  assert.equal(body.reason, 'fx_market_closed_weekend');
  assert.deepEqual(body.results, []);
});

test('retired retest agents remain observation-only and never submit orders', async () => {
  const writes = [];
  const store = { prepare: (sql) => ({ bind: (...args) => ({ run: async () => { writes.push({sql,args}); return {}; } }) }) };
  const original = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('retired retest agent must not call exchange'); };
  try {
    const result = await recordRetestSignal(
      { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', GOLD_AUTO_EXECUTE: 'true',
        BITGET_API_KEY: 'present', BITGET_SECRET_KEY: 'present', BITGET_API_PASSPHRASE: 'present' },
      store, { decision: 'BUY' }, { contract: 'EURUSDUSDT' }, WEEKDAY, 'gold-signal-1'
    );
    assert.deepEqual(result, { status: 'signal_only', reason: 'observation_only' });
    assert.equal(networkCalls, 0);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].args[0], 'signal_only');
    assert.equal(writes[0].args[1], 'retest_agents_are_observation_only');
  } finally { globalThis.fetch = original; }
});
