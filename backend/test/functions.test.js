import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as health, liveReadiness } from '../functions/api/health.js';
import { onRequestGet as klines } from '../functions/api/market/klines.js';
import {
  onRequestPost as orders, tradingMode, placeBybitLiveOrder, placeBitgetLiveOrder, resolveBybitBaseUrl, resolveBitgetBaseUrl,
  resolveExecution, liveTradingUids, floorToStep, roundToTick,
} from '../functions/api/orders.js';
import { rateLimit } from '../functions/_lib/http.js';

const req = (url, init) => new Request(url, init);

const bybitInstrument = (overrides = {}) => ({
  retCode: 0,
  result: {
    list: [{
      symbol: 'BTCUSDT', status: 'Trading',
      priceFilter: { tickSize: '0.10' },
      lotSizeFilter: { minOrderQty: '0.001', maxMktOrderQty: '500', qtyStep: '0.001', minNotionalValue: '5', ...(overrides.lotSizeFilter || {}) },
      leverageFilter: { maxLeverage: '100.00', ...(overrides.leverageFilter || {}) },
      ...(overrides.status ? { status: overrides.status } : {}),
    }],
  },
});

/** Routes fake Bybit calls by URL and records them in order. */
const bybitRouter = (calls, { instrument = bybitInstrument(), leverage = { retCode: 0, result: {} } } = {}) => async (url, init) => {
  calls.push({ url, init });
  if (url.includes('/v5/market/instruments-info')) return new Response(JSON.stringify(instrument), { status: 200 });
  if (url.endsWith('/v5/position/set-leverage')) return new Response(JSON.stringify(leverage), { status: 200 });
  return new Response(JSON.stringify({ retCode: 0, result: { orderId: 'ex-1' } }), { status: 200 });
};

const bybitOrder = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, positionNotionalUsd: 100, tpPercent: 0.4, slPercent: 0.2 };
const bybitEnv = { BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's', BYBIT_BASE_URL: 'https://api-testnet.bybit.com' };

test('health reports paper mode by default and never leaks secrets', async () => {
  const r = await health({ env: { BYBIT_API_SECRET: 'topsecret', FIREBASE_PROJECT_ID: 'p' } });
  const j = await r.json();
  assert.equal(j.tradingMode, 'paper');
  assert.equal(j.tpslGuardianEnabled, false, 'the live-only guardian must not manage positions in paper mode');
  assert.equal(JSON.stringify(j).includes('topsecret'), false);
});

test('live readiness fails closed for rejected Bitget credentials and exchange-edge blocks', async () => {
  const env = {
    TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: 'authorised-user',
    BITGET_API_KEY: 'key', BITGET_SECRET_KEY: 'secret', BITGET_API_PASSPHRASE: 'pass',
    BITGET_BASE_URL: 'https://api.bitget.com',
  };
  const rejected = await liveReadiness(env, async () => new Response(
    JSON.stringify({ code: '40012', msg: 'apikey/password is incorrect' }),
    { status: 400, headers: { 'content-type': 'application/json' } },
  ));
  assert.equal(rejected.liveExecutionReady, false);
  assert.equal(rejected.bitgetApiAuthenticated, false);
  assert.equal(rejected.bitgetApiErrorCode, '40012');

  const blocked = await liveReadiness(env, async () => new Response(
    JSON.stringify({ cloudflare: 'block' }),
    { status: 403, headers: { 'content-type': 'application/json' } },
  ));
  assert.equal(blocked.liveExecutionReady, false);
  assert.equal(blocked.bitgetApiErrorCode, 'http_403');
});

test('Demo remains independent while Live requires BOTH server flags', () => {
  assert.equal(tradingMode({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' }, 'demo'), 'demo');
  assert.equal(tradingMode({ TRADING_MODE: 'paper', LIVE_TRADING_ENABLED: 'false' }, 'live'), 'paper');
  assert.equal(tradingMode({ TRADING_MODE: 'live' }), 'paper');
  assert.equal(tradingMode({ LIVE_TRADING_ENABLED: 'true' }), 'paper');
  assert.equal(tradingMode({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' }), 'live');
});

test('Live is never inferred: it needs an explicit request and both server flags', () => {
  const base = { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' };
  assert.deepEqual(resolveExecution(base, undefined, 'anyone'), { mode: 'paper' });
  assert.deepEqual(resolveExecution(base, 'demo', 'anyone'), { mode: 'demo' });
  const off = resolveExecution({ TRADING_MODE: 'paper' }, 'live', 'anyone');
  assert.equal(off.denied, 'live_execution_not_enabled');
  assert.equal(off.status, 403);
});

test('Live requires an explicit UID allowlist or an explicit wildcard opt-in', () => {
  const base = { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' };
  const empty = resolveExecution(base, 'live', 'anyone');
  assert.equal(empty.denied, 'live_not_authorized_for_user');
  assert.deepEqual(resolveExecution({ ...base, LIVE_TRADING_UIDS: '*' }, 'live', 'anyone'), { mode: 'live' });
  const blank = resolveExecution({ ...base, LIVE_TRADING_UIDS: ' ,, ' }, 'live', 'anyone');
  assert.equal(blank.denied, 'live_not_authorized_for_user');

  const restricted = { ...base, LIVE_TRADING_UIDS: 'owner-1, owner-2' };
  assert.deepEqual(liveTradingUids(restricted), ['owner-1', 'owner-2']);
  assert.deepEqual(resolveExecution(restricted, 'live', 'owner-2'), { mode: 'live' });
  const stranger = resolveExecution(restricted, 'live', 'stranger');
  assert.equal(stranger.denied, 'live_not_authorized_for_user');
  assert.equal(stranger.status, 403);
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

test('step and tick helpers round safely', () => {
  assert.equal(floorToStep(1.0, 0.001), 1);
  assert.equal(floorToStep(0.0129999, 0.001), 0.012);
  assert.equal(floorToStep(0.0004, 0.001), 0);
  assert.equal(floorToStep(-1, 0.001), 0);
  assert.equal(roundToTick(100.4, 0.1), 100.4);
  assert.equal(roundToTick(0.00001234, 0.00000001), 0.00001234);
  assert.equal(roundToTick(0, 0.1), 0);
});

test('live order fails closed without credentials and signs when present', async () => {
  const noEndpoint = await placeBybitLiveOrder(bybitOrder, { BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's' }, fetch, 100);
  assert.equal(noEndpoint.error, 'bybit_base_url_not_configured');
  const noCreds = await placeBybitLiveOrder(bybitOrder, { BYBIT_BASE_URL: 'https://api-testnet.bybit.com' }, fetch, 100);
  assert.equal(noCreds.ok, false);

  const calls = [];
  const ok = await placeBybitLiveOrder(bybitOrder, bybitEnv, bybitRouter(calls), 100);
  assert.equal(ok.ok, true);
  assert.equal(ok.exchangeOrderId, 'ex-1');
  assert.equal(calls.length, 3);
  assert.ok(calls[0].url.startsWith('https://api-testnet.bybit.com/v5/market/instruments-info'), 'reads contract rules first');
  assert.ok(calls[1].url.endsWith('/v5/position/set-leverage'), 'sets leverage before ordering');
  assert.ok(calls[2].url.startsWith('https://api-testnet.bybit.com'), 'uses explicitly configured testnet endpoint');
  const leverageBody = JSON.parse(calls[1].init.body);
  assert.equal(leverageBody.buyLeverage, '10');
  assert.equal(leverageBody.sellLeverage, '10');
  const sent = JSON.parse(calls[2].init.body);
  assert.equal(sent.orderLinkId, bybitOrder.clientOrderId);
  assert.equal(sent.qty, '1.000'); // risk engine's approved 100 USD notional / price 100
  assert.equal(sent.takeProfit, '100.4');
  assert.equal(sent.stopLoss, '99.8', 'structural stop is attached with exchange-side protection');
  assert.equal(sent.tpslMode, 'Full');
  assert.equal(ok.protectionAccepted, true);
  assert.equal(ok.stopLossPrice, 99.8);
  assert.ok(calls[2].init.headers['X-BAPI-SIGN']);
});

test('Bybit treats an unchanged leverage (110043) as success but stops on other leverage errors', async () => {
  const unchanged = await placeBybitLiveOrder(bybitOrder, bybitEnv, bybitRouter([], { leverage: { retCode: 110043 } }), 100);
  assert.equal(unchanged.ok, true);
  const rejected = await placeBybitLiveOrder(bybitOrder, bybitEnv, bybitRouter([], { leverage: { retCode: 10001 } }), 100);
  assert.equal(rejected.error, 'bybit_leverage_rejected:10001');
});

test('Bybit refuses orders that violate the contract rules before any signed request', async () => {
  const tooSmallCalls = [];
  const tooSmall = await placeBybitLiveOrder(bybitOrder, bybitEnv, bybitRouter(tooSmallCalls, { instrument: bybitInstrument({ lotSizeFilter: { minOrderQty: '5' } }) }), 100);
  assert.equal(tooSmall.error, 'bybit_order_size_outside_contract_limits');
  assert.equal(tooSmallCalls.length, 1, 'only the public contract lookup was made');

  const highLeverage = await placeBybitLiveOrder(bybitOrder, bybitEnv, bybitRouter([], { instrument: bybitInstrument({ leverageFilter: { maxLeverage: '5.00' } }) }), 100);
  assert.equal(highLeverage.error, 'bybit_contract_leverage_limit_exceeded');

  const closed = await placeBybitLiveOrder(bybitOrder, bybitEnv, bybitRouter([], { instrument: bybitInstrument({ status: 'Closed' }) }), 100);
  assert.equal(closed.error, 'bybit_contract_unavailable_or_not_trading');

  const badPrice = await placeBybitLiveOrder(bybitOrder, bybitEnv, bybitRouter([]), 0);
  assert.equal(badPrice.error, 'no_price_for_sizing');
});

test('rate limiter blocks after limit and recovers after window', () => {
  const k = 'test-key';
  assert.equal(rateLimit(k, 2, 1000, 0), true);
  assert.equal(rateLimit(k, 2, 1000, 1), true);
  assert.equal(rateLimit(k, 2, 1000, 2), false);
  assert.equal(rateLimit(k, 2, 1000, 2000), true);
});


test('Live endpoint rejects untrusted Bybit base URLs', async () => {
  const result = await placeBybitLiveOrder(bybitOrder, { BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's', BYBIT_BASE_URL: 'http://127.0.0.1' }, fetch, 100);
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
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };
  const missing = await placeBitgetLiveOrder(order, { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's' }, fetch, 100);
  assert.equal(missing.error, 'bitget_credentials_not_configured');
});

test('Bitget live order sets leverage then submits market order with exchange TP and structural entry SL', async () => {
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'SHORT', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };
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
  assert.equal(body.presetStopLossPrice, '100.2', 'short structural stop is above entry');
  assert.equal(result.protectionAccepted, true);
  assert.equal(result.stopLossPrice, 100.2);
  assert.ok(calls[2].init.headers['ACCESS-SIGN']);
});

test('Bitget accepts only the documented primary and legacy HTTPS REST hosts', async () => {
  assert.equal(resolveBitgetBaseUrl('https://api.bitget.com').base, 'https://api.bitget.com');
  assert.equal(resolveBitgetBaseUrl('https://capi.bitget.com').base, 'https://capi.bitget.com');
  assert.equal(resolveBitgetBaseUrl('http://capi.bitget.com').error, 'untrusted_bitget_base_url');
  assert.equal(resolveBitgetBaseUrl('https://evil.example').error, 'untrusted_bitget_base_url');
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, tpPercent: 0.4, slPercent: 0.2 };
  const result = await placeBitgetLiveOrder(order, {
    BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p',
    BITGET_BASE_URL: 'https://evil.example',
  }, fetch, 100);
  assert.equal(result.error, 'untrusted_bitget_base_url');
});


test('trailing stop: first stop must lock profit; later stops only tighten; never in front of the mark', async () => {
  const { trailingStopAllowed } = await import('../functions/api/positions.js');
  const longOpen = { entryPrice: 100, markPrice: 103, stopLoss: null };
  assert.equal(trailingStopAllowed('LONG', 99, longOpen), false, 'no loss-zone stop');
  assert.equal(trailingStopAllowed('LONG', 100, longOpen), false, 'break-even exactly is not profit');
  assert.equal(trailingStopAllowed('LONG', 101, longOpen), true);
  assert.equal(trailingStopAllowed('LONG', 103.5, longOpen), false, 'must stay behind the mark');
  const longTrailed = { ...longOpen, stopLoss: 101.5 };
  assert.equal(trailingStopAllowed('LONG', 101, longTrailed), false, 'never loosens');
  assert.equal(trailingStopAllowed('LONG', 102, longTrailed), true);
  const shortOpen = { entryPrice: 100, markPrice: 97, stopLoss: null };
  assert.equal(trailingStopAllowed('SHORT', 101, shortOpen), false);
  assert.equal(trailingStopAllowed('SHORT', 99, shortOpen), true);
  assert.equal(trailingStopAllowed('SHORT', 96.5, shortOpen), false);
  assert.equal(trailingStopAllowed('SHORT', 98.5, { ...shortOpen, stopLoss: 98 }), false);
  assert.equal(trailingStopAllowed('SHORT', 97.5, { ...shortOpen, stopLoss: 98 }), true);
  assert.equal(trailingStopAllowed('LONG', 101, { markPrice: 103, stopLoss: null }), false, 'unknown entry fails closed');
});
