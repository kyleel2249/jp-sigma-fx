import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { bybitHeaders, bitgetHeaders, hmacSha256Hex } from '../functions/_lib/sign.js';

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

test('Bitget headers use Base64 HMAC-SHA256 of timestamp, method, path and body', async () => {
  const body = '{"symbol":"BTCUSDT"}';
  const timestamp = 1700000000000;
  const headers = await bitgetHeaders({
    apiKey: 'K', apiSecret: 'S', passphrase: 'P',
    requestPath: '/api/v2/mix/order/place-order', body, timestamp,
  });
  const expected = createHmac('sha256', 'S')
    .update(String(timestamp) + 'POST/api/v2/mix/order/place-order' + body)
    .digest('base64');
  assert.equal(headers['ACCESS-SIGN'], expected);
  assert.equal(headers['ACCESS-KEY'], 'K');
  assert.equal(headers['ACCESS-PASSPHRASE'], 'P');
});

test('Bitget headers trim outer credential whitespace before signing', async () => {
  const timestamp = 1700000000000;
  const headers = await bitgetHeaders({
    apiKey: ' K\\n', apiSecret: ' S\\n', passphrase: ' P\\n',
    requestPath: '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT',
    method: 'GET', timestamp,
  });
  const expected = createHmac('sha256', 'S')
    .update(String(timestamp) + 'GET/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT')
    .digest('base64');
  assert.equal(headers['ACCESS-KEY'], 'K');
  assert.equal(headers['ACCESS-PASSPHRASE'], 'P');
  assert.equal(headers['ACCESS-SIGN'], expected);
});
