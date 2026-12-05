import test from 'node:test';
import assert from 'node:assert/strict';
import { limitsFromEnv, riskPolicyFromEnv, validatePortfolioExposure } from '../functions/_lib/risk.js';
import { bitgetFetch, classifyBitgetFailure } from '../functions/_lib/bitget-net.js';
import { isGoldAgentOrder, SERVER_GOLD_CONTRACTS } from '../functions/api/orders.js';
import { TRADING_SYMBOLS, isTradableSymbol, symbolRejection } from '../functions/_lib/trading-universe.js';
import { onRequest as middleware } from '../functions/api/_middleware.js';

const limits = limitsFromEnv({});
const order = { symbol: 'XAUUSDT', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50 };

test('policy defaults keep the strict behaviour', () => {
  assert.deepEqual(riskPolicyFromEnv({}), { governance: 'enforce', portfolio: 'enforce', goldOwner: 'both' });
  assert.deepEqual(riskPolicyFromEnv({ STRATEGY_GOVERNANCE_MODE: 'bogus', PORTFOLIO_RISK_MODE: '', GOLD_EXECUTION_OWNER: 'x' }),
    { governance: 'enforce', portfolio: 'enforce', goldOwner: 'both' });
});

test('policy accepts explicit owner-controlled modes', () => {
  assert.deepEqual(riskPolicyFromEnv({ STRATEGY_GOVERNANCE_MODE: 'self_approve', PORTFOLIO_RISK_MODE: 'ADVISORY', GOLD_EXECUTION_OWNER: 'server' }),
    { governance: 'self_approve', portfolio: 'advisory', goldOwner: 'server' });
});

test('advisory exposure mode reports breaches as warnings and allows the order', () => {
  const big = [{ symbol: 'XAUUSDT', size: 1, notionalUsd: 990 }];
  assert.equal(validatePortfolioExposure(order, big, limits).ok, false);
  const advisory = validatePortfolioExposure(order, big, limits, 'advisory');
  assert.equal(advisory.ok, true);
  assert.ok(advisory.warnings.some((w) => w.includes('symbol exposure')));
});

test('unavailable positions: enforce fails closed, advisory warns', () => {
  assert.equal(validatePortfolioExposure(order, null, limits).ok, false);
  const advisory = validatePortfolioExposure(order, null, limits, 'advisory');
  assert.equal(advisory.ok, true);
  assert.equal(advisory.warnings.length, 1);
});

test('Bitget IP-whitelist rejection is classified with a fix', () => {
  assert.equal(classifyBitgetFailure({ httpStatus: 400, code: '40018' }).reason, 'api_key_ip_whitelist');
  assert.equal(classifyBitgetFailure({ httpStatus: 403, contentType: 'text/html' }).reason, 'edge_blocked');
  assert.equal(classifyBitgetFailure({ httpStatus: 200, code: '00000' }), null);
});

test('bitgetFetch retries GET network errors but never retries POST', async () => {
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls === 1) throw new Error('network'); return { ok: true, status: 200 }; };
  const res = await bitgetFetch('https://api.bitget.com/x', {}, { fetchImpl: flaky, retries: 2 });
  assert.equal(res.ok, true);
  assert.equal(calls, 2);

  let postCalls = 0;
  const failing = async () => { postCalls += 1; throw new Error('network'); };
  await assert.rejects(bitgetFetch('https://api.bitget.com/order', { method: 'POST', body: '{}' }, { fetchImpl: failing, retries: 2 }));
  assert.equal(postCalls, 1);
});

test('gold order detection and server-owned contracts', () => {
  assert.equal(isGoldAgentOrder({ agentId: 'gold-xautusdt' }), true);
  assert.equal(isGoldAgentOrder({ strategyId: 'gold-breakout-retest' }), true);
  assert.equal(isGoldAgentOrder({ agentId: 'day_sol' }), false);
  assert.ok(SERVER_GOLD_CONTRACTS.has('XAUTUSDT'));
  assert.equal(SERVER_GOLD_CONTRACTS.has('XAUUSDT'), false);
});

test('trading universe is exactly XAUT, SOL and SOPH', () => {
  assert.deepEqual([...TRADING_SYMBOLS], ['XAUTUSDT', 'SOLUSDT', 'SOPHUSDT']);
  for (const s of TRADING_SYMBOLS) assert.equal(isTradableSymbol(s), true);
  for (const s of ['BTCUSDT', 'ETHUSDT', 'XRPUSDT', 'XAUUSDT', 'XAGUSDT', '', undefined]) assert.equal(isTradableSymbol(s), false, String(s));
  assert.equal(symbolRejection('BTCUSDT').error, 'symbol_not_in_trading_universe');
});

test('the API middleware refuses an off-universe order before any other work', async () => {
  let reachedHandler = false;
  const next = async () => { reachedHandler = true; return new Response('{}', { status: 200 }); };
  const post = (symbol) => new Request('https://x/api/orders', { method: 'POST', body: JSON.stringify({ symbol }) });
  const refused = await middleware({ request: post('BTCUSDT'), env: {}, next });
  assert.equal(refused.status, 422);
  assert.equal((await refused.json()).error, 'symbol_not_in_trading_universe');
  assert.equal(reachedHandler, false);
  const allowed = await middleware({ request: post('SOLUSDT'), env: {}, next });
  assert.equal(allowed.status, 200);
  assert.equal(reachedHandler, true);
});
