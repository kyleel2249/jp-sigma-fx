import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { bitgetHeaders } from '../functions/_lib/sign.js';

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
    apiKey: ' K\n', apiSecret: ' S\n', passphrase: ' P\n',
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
