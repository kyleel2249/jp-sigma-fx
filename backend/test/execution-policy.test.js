import test from 'node:test';
import assert from 'node:assert/strict';
import { riskPolicyFromEnv } from '../functions/_lib/risk.js';
import { bitgetFetch, classifyBitgetFailure } from '../functions/_lib/bitget-net.js';
import { TRADING_SYMBOLS, isTradableSymbol, symbolRejection } from '../functions/_lib/trading-universe.js';
import { onRequest as middleware } from '../functions/api/_middleware.js';


test('strategy governance gates are removed: the policy is always self_approve, whatever the environment says', () => {
  assert.deepEqual(riskPolicyFromEnv({}), { governance: 'self_approve', goldOwner: 'app' });
  assert.equal(riskPolicyFromEnv({ STRATEGY_GOVERNANCE_MODE: 'enforce' }).governance, 'self_approve');
  assert.equal(riskPolicyFromEnv({ STRATEGY_GOVERNANCE_MODE: ' ENFORCE ' }).governance, 'self_approve');
  assert.equal(riskPolicyFromEnv({ STRATEGY_GOVERNANCE_MODE: 'bogus' }).governance, 'self_approve');
});

test('policy accepts explicit owner-controlled modes', () => {
  assert.deepEqual(riskPolicyFromEnv({ STRATEGY_GOVERNANCE_MODE: 'self_approve', GOLD_EXECUTION_OWNER: 'server' }),
    { governance: 'self_approve', goldOwner: 'server' });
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

test('default trading universe includes GBPUSD and Gold only', () => {
  assert.deepEqual([...TRADING_SYMBOLS], ['GBPUSDUSDT', 'XAUUSDT']);
  for (const s of TRADING_SYMBOLS) assert.equal(isTradableSymbol(s), true);
  for (const s of ['BTCUSDT', 'ETHUSDT', 'XRPUSDT', 'XAUTUSDT', 'XAGUSDT', '', undefined]) assert.equal(isTradableSymbol(s), false, String(s));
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
  const allowed = await middleware({ request: post('GBPUSDUSDT'), env: {}, next });
  assert.equal(allowed.status, 200);
  assert.equal(reachedHandler, true);
});
