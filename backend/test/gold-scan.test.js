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
