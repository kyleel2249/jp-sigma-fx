import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultUserId, requireUser } from '../functions/_lib/auth.js';

const req = (headers = {}) => new Request('https://x/api/orders', { method: 'POST', headers });

test('every request runs as the configured owner identity, whatever it sends', async () => {
  const env = { DEFAULT_USER_ID: 'owner-1' };
  for (const headers of [{}, { authorization: 'Bearer open-access' }, { authorization: 'Bearer not-a-real-token' }, { authorization: 'Basic abc' }]) {
    const r = await requireUser(req(headers), env);
    assert.equal(r.error, undefined);
    assert.equal(r.uid, 'owner-1');
    assert.equal(r.open, true);
  }
});

test('the identity defaults to "operator" and is trimmed', () => {
  assert.equal(defaultUserId({}), 'operator');
  assert.equal(defaultUserId(undefined), 'operator');
  assert.equal(defaultUserId({ DEFAULT_USER_ID: '  ' }), 'operator');
  assert.equal(defaultUserId({ DEFAULT_USER_ID: ' owner-1 ' }), 'owner-1');
});
