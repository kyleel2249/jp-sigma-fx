import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as health } from '../functions/api/health.js';
import { onRequestGet as klines } from '../functions/api/market/klines.js';
import { onRequestPost as orders, tradingMode, placeBybitLiveOrder, placeBitgetLiveOrder, resolveBybitBaseUrl, resolveBitgetBaseUrl } from '../functions/api/orders.js';
import { rateLimit } from '../functions/_lib/http.js';

const req = (url, init) => new Request(url, init);

test('health reports paper mode by default and never leaks secrets', async () => {
  const r = await health({ env: { BYBIT_API_SECRET: 'topsecret', FIREBASE_PROJECT_ID: 'p' } });
  const j = await r.json();
  assert.equal(j.tradingMode, 'paper');
  assert.equal(JSON.stringify(j).includes('topsecret'), false);
});

test('Demo remains independent while Live requires BOTH server flags', () => {
  assert.equal(tradingMode({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' }, 'demo'), 'demo');
  assert.equal(tradingMode({ TRADING_MODE: 'paper', LIVE_TRADING_ENABLED: 'false' }, 'live'), 'paper');
  assert.equal(tradingMode({ TRADING_MODE: 'live' }), 'paper');
  assert.equal(tradingMode({ LIVE_TRADING_ENABLED: 'true' }), 'paper');
  assert.equal(tradingMode({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' }), 'live');
});

test('klines validates input before any upstream call', async () => {
  const bad = await klines({ request: req('https://x/api/market/klines?exchange=bybit&symbol=BTC%26x'), env: {} });
  assert.equal(bad.status, 400);
  const bad2 = await klines({ request: req('https://x/api/market/klines?exchange=kraken&symbol=BTCUSDT'), env: {} });
  assert.equal(bad2.status, 400);
});

test('orders require a bearer token and valid JSON', async () => {
  const r = await orders({ request: req('https://x/api/orders', { method: 'POST', body: '{}' }), env: { FIREBASE_PROJECT_ID: 'p' } });
  assert.equal(r.status, 401);
});

test('live order fails closed without credentials and signs when present', async () => {
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2 };
  const noEndpoint = await placeBybitLiveOrder(order, { BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's' }, fetch, 100);
  assert.equal(noEndpoint.error, 'bybit_base_url_not_configured');
  const noCreds = await placeBybitLiveOrder(order, { BYBIT_BASE_URL: 'https://api-testnet.bybit.com' }, fetch, 100);
  assert.equal(noCreds.ok, false);
  let seen;
  const fake = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ retCode: 0, result: { orderId: 'ex-1' } }), { status: 200 }); };
  const ok = await placeBybitLiveOrder(order, { BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's', BYBIT_BASE_URL: 'https://api-testnet.bybit.com' }, fake, 100);
  assert.equal(ok.exchangeOrderId, 'ex-1');
  assert.ok(seen.url.startsWith('https://api-testnet.bybit.com'), 'uses explicitly configured testnet endpoint');
  const sent = JSON.parse(seen.init.body);
  assert.equal(sent.orderLinkId, order.clientOrderId);
  assert.equal(sent.qty, '1.0000'); // 10 USD * 10x / price 100
  assert.ok(Number(sent.stopLoss) < 100 && Number(sent.takeProfit) > 100);
  assert.ok(seen.init.headers['X-BAPI-SIGN']);
});

test('rate limiter blocks after limit and recovers after window', () => {
  const k = 'test-key';
  assert.equal(rateLimit(k, 2, 1000, 0), true);
  assert.equal(rateLimit(k, 2, 1000, 1), true);
  assert.equal(rateLimit(k, 2, 1000, 2), false);
  assert.equal(rateLimit(k, 2, 1000, 2000), true);
});


test('Live endpoint rejects untrusted Bybit base URLs', async () => {
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2 };
  const result = await placeBybitLiveOrder(order, { BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's', BYBIT_BASE_URL: 'http://127.0.0.1' }, fetch, 100);
  assert.equal(result.error, 'untrusted_bybit_base_url');
});

test('Bybit endpoint resolver rejects missing, invalid and untrusted endpoints', () => {
  assert.equal(resolveBybitBaseUrl('').error, 'bybit_base_url_not_configured');
  assert.equal(resolveBybitBaseUrl('not a url').error, 'invalid_bybit_base_url');
  assert.equal(resolveBybitBaseUrl('http://api.bybit.com').error, 'untrusted_bybit_base_url');
  assert.equal(resolveBybitBaseUrl('https://evil.example').error, 'untrusted_bybit_base_url');
  assert.equal(resolveBybitBaseUrl('https://api.bybit.com').base, 'https://api.bybit.com');
});

test('Bitget live order requires API key, secret and passphrase', async () => {
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, tpPercent: 0.4, slPercent: 0.2 };
  const missing = await placeBitgetLiveOrder(order, { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's' }, fetch, 100);
  assert.equal(missing.error, 'bitget_credentials_not_configured');
});

test('Bitget live order sets leverage then submits market order with exchange TP/SL', async () => {
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'SHORT', capitalUsd: 10, leverage: 5, tpPercent: 0.4, slPercent: 0.2 };
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    const payload = calls.length === 1
      ? { code: '00000', data: [{ symbol: 'BTCUSDT', symbolStatus: 'normal', maxLever: '125', sizeMultiplier: '0.001', volumePlace: '3', minTradeNum: '0.001', maxMarketOrderQty: '100', minTradeUSDT: '5', pricePlace: '1' }] }
      : calls.length === 2
        ? { code: '00000', data: 'success' }
        : { code: '00000', data: { orderId: 'bg-123', clientOid: order.clientOrderId } };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  const env = { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
  const result = await placeBitgetLiveOrder(order, env, fake, 100);
  assert.equal(result.ok, true);
  assert.equal(result.exchangeOrderId, 'bg-123');
  assert.equal(calls.length, 3);
  assert.ok(calls[0].url.includes('/api/v2/mix/market/contracts?'));
  assert.ok(calls[1].url.endsWith('/api/v2/mix/account/set-leverage'));
  const body = JSON.parse(calls[2].init.body);
  assert.equal(body.productType, 'USDT-FUTURES');
  assert.equal(body.side, 'sell');
  assert.equal(body.tradeSide, 'open');
  assert.equal(body.orderType, 'market');
  assert.equal(body.clientOid, order.clientOrderId);
  assert.equal(body.size, '0.500');
  assert.ok(Number(body.presetStopSurplusPrice) < 100);
  assert.ok(Number(body.presetStopLossPrice) > 100);
  assert.ok(calls[2].init.headers['ACCESS-SIGN']);
});

test('Bitget refuses an untrusted API host', async () => {
  assert.equal(resolveBitgetBaseUrl('https://evil.example').error, 'untrusted_bitget_base_url');
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, tpPercent: 0.4, slPercent: 0.2 };
  const result = await placeBitgetLiveOrder(order, {
    BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p',
    BITGET_BASE_URL: 'https://evil.example',
  }, fetch, 100);
  assert.equal(result.error, 'untrusted_bitget_base_url');
});
