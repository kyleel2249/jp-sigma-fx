import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../functions/api/strategy/ranking.js';

test('the app ranking endpoint requires a signed-in user', async () => {
  const request = new Request('https://x/api/strategy/ranking');
  const response = await onRequestGet({ request, env: {} });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthorized');
});
