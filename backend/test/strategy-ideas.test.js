import test from 'node:test';
import assert from 'node:assert/strict';
import { auditOwnerAllowed, summarizeIdeaAudit, onRequestGet } from '../functions/api/strategy/ideas.js';

test('configured operator can read audit independently of Live trading allowlist', () => {
  assert.equal(auditOwnerAllowed({ DEFAULT_USER_ID: 'operator', LIVE_TRADING_UIDS: '' }, 'operator'), true);
  assert.equal(auditOwnerAllowed({ DEFAULT_USER_ID: 'operator', LIVE_TRADING_UIDS: 'other-user' }, 'operator'), true);
});

test('explicit audit UID can be allowed without granting Live trading access', () => {
  assert.equal(auditOwnerAllowed({ DEFAULT_USER_ID: 'operator', LIVE_TRADING_UIDS: '', STRATEGY_AUDIT_UIDS: 'audit-user' }, 'audit-user'), true);
  assert.equal(auditOwnerAllowed({ DEFAULT_USER_ID: 'operator', LIVE_TRADING_UIDS: '' }, 'other-user'), false);
});

test('audit summary remains observational and groups filters by evidence family', () => {
  const summary = summarizeIdeaAudit([{ mode: 'live', classification: 'discarded', filters: ['market_structure_break', 'liquidity_sweep'] }]);
  assert.equal(summary.sampleSize, 1);
  assert.ok(summary.evidenceFamilies.some(x => x.family === 'market_structure'));
  assert.ok(summary.evidenceFamilies.some(x => x.family === 'liquidity'));
  assert.match(summary.policy, /no filter is auto-relaxed/);
});

test('audit route accepts a request without a bearer token for the configured operator', async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      const entry = { sql, values: [] };
      statements.push(entry);
      return {
        bind(...values) { entry.values = values; return this; },
        async all() { return { results: [] }; },
      };
    },
  };
  const response = await onRequestGet({
    request: new Request('https://api.example.com/api/strategy/ideas?limit=50'),
    env: { DEFAULT_USER_ID: 'operator', LIVE_TRADING_UIDS: '', LEDGER_DB: db },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.items, []);
  assert.equal(statements.length, 2);
  assert.equal(statements[1].values[0], 'operator');
});
