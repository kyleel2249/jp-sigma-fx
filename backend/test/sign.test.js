import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { bybitHeaders, hmacSha256Hex } from '../functions/_lib/sign.js';

test('HMAC matches node:crypto reference', async () => {
  const ref = createHmac('sha256', 'secret').update('message').digest('hex');
  assert.equal(await hmacSha256Hex('secret', 'message'), ref);
});

test('bybit headers sign timestamp+key+recvWindow+body', async () => {
  const body = '{"a":1}';
  const h = await bybitHeaders({ apiKey: 'K', apiSecret: 'S', body, timestamp: 1700000000000, recvWindow: 5000 });
  assert.equal(h['X-BAPI-SIGN'], createHmac('sha256', 'S').update('1700000000000K5000' + body).digest('hex'));
  assert.equal(h['X-BAPI-API-KEY'], 'K');
});
