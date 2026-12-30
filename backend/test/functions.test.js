import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as health, liveReadiness } from '../functions/api/health.js';
import { onRequestGet as klines } from '../functions/api/market/klines.js';
import {
  onRequestPost as orders, tradingMode, placeBitgetLiveOrder, resolveBitgetBaseUrl,
  resolveExecution, liveTradingUids, floorToStep, roundToTick, reconcileBitgetOrder, normalizeBitgetClientOid,
} from '../functions/api/orders.js';
import { rateLimit } from '../functions/_lib/http.js';
import { requireUser, defaultUserId } from '../functions/_lib/auth.js';
import { FOREX_STRATEGY_ID, validateForexContractSession } from '../functions/_lib/forex-policy.js';

const req = (url, init) => new Request(url, init);

test('health reports disabled execution when live configuration is absent and never leaks secrets', async () => {
  const r = await health({ env: { BITGET_SECRET_KEY: 'topsecret' } });
  const j = await r.json();
  assert.equal(j.tradingMode, 'disabled');
  assert.equal(j.tpslGuardianEnabled, false, 'the live-only guardian stays off until exchange readiness is proven');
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

test('Live is the only supported execution mode and requires BOTH server flags', () => {
  assert.equal(tradingMode({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' }, 'live'), 'live');
  assert.equal(tradingMode({ TRADING_MODE: 'paper', LIVE_TRADING_ENABLED: 'false' }, 'live'), 'disabled');
  assert.equal(tradingMode({ TRADING_MODE: 'live' }, 'live'), 'disabled');
  assert.equal(tradingMode({ LIVE_TRADING_ENABLED: 'true' }, 'live'), 'disabled');
  assert.equal(tradingMode({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' }, 'simulated'), 'disabled');
});

test('Simulated, paper and missing execution modes are rejected instead of simulated', () => {
  const base = { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' };
  for (const requested of [undefined, 'simulated', 'paper', '']) {
    const result = resolveExecution(base, requested, 'anyone');
    assert.equal(result.denied, 'execution_mode_required');
    assert.equal(result.status, 400);
    assert.equal(result.mode, 'disabled');
  }
  const demo = resolveExecution({}, 'demo', 'operator');
  assert.deepEqual(demo, { mode: 'demo' }, 'Demo needs no Bitget credentials or Live flags');
  const demoOff = resolveExecution({ DEMO_ENABLED: 'false' }, 'demo', 'operator');
  assert.equal(demoOff.denied, 'demo_execution_disabled');
  const off = resolveExecution({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'false' }, 'live', 'anyone');
  assert.equal(off.denied, 'live_execution_not_enabled');
  assert.equal(off.status, 403);
});

test('only a current GBPUSD MTF strategy decision may create a new Live entry', () => {
  const now = Date.now();
  const body = {
    strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', side: 'LONG', session: 'LONDON',
    sessionEvidence: { setupType: 'forex_mtf_break_retest', observedAtMs: now, h4Bias: 'LONG', h1Bias: 'LONG',
      h1CloseBreakout: true, m5Retest: true, m5Rejection: true, m5RejectionDirection: 'LONG' }
  };
  assert.equal(validateForexContractSession(body, now, { currentSession: 'LONDON' }).ok, true);
  assert.equal(validateForexContractSession({ ...body, strategyId: 'fx-break-retest' }, now, { currentSession: 'LONDON' }).ok, false);
  assert.equal(validateForexContractSession({ ...body, sessionEvidence: undefined }, now, { currentSession: 'LONDON' }).ok, true);
  assert.equal(validateForexContractSession({ ...body, session: 'ASIA' }, now, { currentSession: 'ASIA' }).ok, true);
});

test('Live requires a UID allowlist; an explicit * entry (owner decision) authorizes any caller', () => {
  const base = { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' };
  const empty = resolveExecution(base, 'live', 'anyone');
  assert.equal(empty.denied, 'live_not_authorized_for_user');
  const wildcard = resolveExecution({ ...base, LIVE_TRADING_UIDS: '*' }, 'live', 'anyone');
  assert.deepEqual(wildcard, { mode: 'live' });
  const anonymous = resolveExecution({ ...base, LIVE_TRADING_UIDS: '*' }, 'live', '');
  assert.equal(anonymous.denied, 'live_not_authorized_for_user');
  assert.equal(anonymous.status, 403);
  const mixedWildcard = resolveExecution({ ...base, LIVE_TRADING_UIDS: 'owner-1,*' }, 'live', 'someone-else');
  assert.deepEqual(mixedWildcard, { mode: 'live' });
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
  const bad = await klines({ request: req('https://x/api/market/klines?exchange=bitget&symbol=SOL%26x'), env: {} });
  assert.equal(bad.status, 400);
  const bad2 = await klines({ request: req('https://x/api/market/klines?exchange=kraken&symbol=SOLUSDT'), env: {} });
  assert.equal(bad2.status, 400);
});

test('open access: no bearer token is needed, requests run as the operator identity', async () => {
  const none = await requireUser(req('https://x/api/orders', { method: 'POST' }), {});
  assert.equal(none.error, undefined);
  assert.equal(none.uid, 'operator');
  const junk = await requireUser(req('https://x/api/orders', { method: 'POST', headers: { authorization: 'Bearer open-access' } }), {});
  assert.equal(junk.error, undefined);
  assert.equal(junk.uid, 'operator');
  assert.equal(defaultUserId({ DEFAULT_USER_ID: ' owner-1 ' }), 'owner-1');
  const configured = await requireUser(req('https://x/api/orders', { method: 'POST' }), { DEFAULT_USER_ID: 'owner-1' });
  assert.equal(configured.uid, 'owner-1');
});

test('orders are no longer refused for a missing token; they are validated instead', async () => {
  const r = await orders({ request: req('https://x/api/orders', { method: 'POST', body: '{}' }), env: {} });
  assert.notEqual(r.status, 401);
  assert.equal(r.status, 400);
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

test('rate limiter blocks after limit and recovers after window', () => {
  const k = 'test-key';
  assert.equal(rateLimit(k, 2, 1000, 0), true);
  assert.equal(rateLimit(k, 2, 1000, 1), true);
  assert.equal(rateLimit(k, 2, 1000, 2), false);
  assert.equal(rateLimit(k, 2, 1000, 2000), true);
});


test('Bitget live order requires API key, secret and passphrase', async () => {
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'SOLUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };
  const missing = await placeBitgetLiveOrder(order, { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's' }, fetch, 100);
  assert.equal(missing.error, 'bitget_credentials_not_configured');
});

test('Bitget live order sets leverage then submits market order with exchange TP and structural entry SL (stops switched on)', async () => {
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'SOLUSDT', side: 'SHORT', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    const payload = calls.length === 1
      ? { code: '00000', data: [{ symbol: 'SOLUSDT', symbolStatus: 'normal', maxLever: '125', sizeMultiplier: '0.001', volumePlace: '3', minTradeNum: '0.001', maxMarketOrderQty: '100', minTradeUSDT: '5', pricePlace: '1' }] }
      : calls.length === 2
        ? { code: '00000', data: 'success' }
        : { code: '00000', data: { orderId: 'bg-123', clientOid: order.clientOrderId } };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  const env = { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p', STOP_LOSS_ENABLED: 'true' };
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
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'SOLUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, tpPercent: 0.4, slPercent: 0.2 };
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


test('ambiguous Bitget market-order POST is reconciled by clientOid without resubmitting', async () => {
  const order = { clientOrderId: 'abcd1234-efab-4567-8901-abcdef123456', symbol: 'SOLUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };
  const calls = [];
  const fake = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes('/market/contracts')) return new Response(JSON.stringify({ code: '00000', data: [{ symbol: 'SOLUSDT', symbolStatus: 'normal', maxLever: '125', sizeMultiplier: '0.001', volumePlace: '3', minTradeNum: '0.001', maxMarketOrderQty: '100', minTradeUSDT: '5', pricePlace: '1' }] }), { status: 200 });
    if (url.includes('/set-leverage')) return new Response(JSON.stringify({ code: '00000', data: 'success' }), { status: 200 });
    if (url.includes('/place-order')) throw new Error('simulated socket timeout after request write');
    if (url.includes('/order/detail?')) return new Response(JSON.stringify({ code: '00000', data: {
      orderId: 'bitget-confirmed-1', clientOid: order.clientOrderId.replaceAll('-', ''), state: 'filled', baseVolume: '0.5', priceAvg: '100.2'
    } }), { status: 200 });
    throw new Error('unexpected request');
  };
  const result = await placeBitgetLiveOrder(order, {
    BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p', STOP_LOSS_ENABLED: 'false'
  }, fake, 100);
  assert.equal(result.ok, true);
  assert.equal(result.reconciled, true);
  assert.equal(result.exchangeOrderId, 'bitget-confirmed-1');
  assert.equal(result.exchangeState, 'filled');
  assert.equal(result.entryPrice, 100.2);
  assert.equal(calls.filter((x) => x.url.includes('/place-order')).length, 1, 'POST is never retried');
  assert.equal(calls.filter((x) => x.url.includes('/order/detail?')).length, 1, 'one read-only reconciliation is performed');
  assert.ok(calls.at(-1).init.headers['ACCESS-SIGN']);
});

test('ambiguous Bitget order remains explicitly unknown when exchange detail cannot confirm it', async () => {
  const order = { clientOrderId: 'abcd1234-efab-4567-8901-abcdef123456', symbol: 'SOLUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };
  const calls = [];
  const fake = async (url) => {
    calls.push(url);
    if (url.includes('/market/contracts')) return new Response(JSON.stringify({ code: '00000', data: [{ symbol: 'SOLUSDT', symbolStatus: 'normal', maxLever: '125', sizeMultiplier: '0.001', volumePlace: '3', minTradeNum: '0.001', maxMarketOrderQty: '100', minTradeUSDT: '5', pricePlace: '1' }] }), { status: 200 });
    if (url.includes('/set-leverage')) return new Response(JSON.stringify({ code: '00000', data: 'success' }), { status: 200 });
    if (url.includes('/place-order')) throw new Error('simulated timeout');
    if (url.includes('/order/detail?')) return new Response(JSON.stringify({ code: '43001', msg: 'order not found' }), { status: 200 });
    throw new Error('unexpected request');
  };
  const result = await placeBitgetLiveOrder(order, {
    BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p', STOP_LOSS_ENABLED: 'false'
  }, fake, 100);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'bitget_order_outcome_unknown');
  assert.equal(calls.filter((x) => x.includes('/place-order')).length, 1);
  assert.equal(calls.filter((x) => x.includes('/order/detail?')).length, 1);
});

test('Bitget clientOid compacts UUIDs to 32 characters and rejects unsupported long IDs', () => {
  assert.equal(normalizeBitgetClientOid('abcd1234-efab-4567-8901-abcdef123456'), 'abcd1234efab45678901abcdef123456');
  assert.equal(normalizeBitgetClientOid('manual-order-123'), 'manual-order-123');
  assert.equal(normalizeBitgetClientOid('this-id-is-too-long-to-send-to-bitget'), null);
});
