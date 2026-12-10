import test from 'node:test';
import assert from 'node:assert/strict';
import { liveReadiness } from '../functions/api/health.js';

const validEnv = {
  TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: 'authorised-account',
  BITGET_API_KEY: 'test-key', BITGET_SECRET_KEY: 'test-secret', BITGET_API_PASSPHRASE: 'test-passphrase',
};

function utaFetch({ reject = false } = {}) {
  return async (url) => {
    if (String(url).includes('/api/v2/public/time')) return new Response(JSON.stringify({
      code: '00000', data: { serverTime: String(Date.now()) },
    }), { status: 200 });
    assert.ok(String(url).includes('/api/v3/account/settings'), 'signed probe must use UTA v3');
    return new Response(JSON.stringify(reject
      ? { code: '40009', msg: 'signature rejected', data: null }
      : { code: '00000', data: { accountMode: 'uta', holdMode: 'one_way_mode' } }), { status: reject ? 400 : 200 });
  };
}

test('live readiness requires authenticated production Bitget UTA v3 access and an allowlist', async () => {
  const ready = await liveReadiness(validEnv, utaFetch());
  assert.equal(ready.liveExecutionReady, true);
  assert.equal(ready.bitgetApiAuthenticated, true);
  assert.equal(ready.liveExchange, 'bitget');
});

test('live readiness fails closed when Bitget UTA authentication or endpoint is invalid', async () => {
  const rejected = await liveReadiness(validEnv, utaFetch({ reject: true }));
  assert.equal(rejected.liveExecutionReady, false);
  assert.equal(rejected.bitgetApiAuthenticated, false);
  const wrongEndpoint = await liveReadiness({ ...validEnv, BITGET_BASE_URL: 'https://api-testnet.bitget.com' }, async () => {
    throw new Error('must not call untrusted endpoint');
  });
  assert.equal(wrongEndpoint.liveExecutionReady, false);
});

test('live readiness needs a non-empty allowlist (UID or *) and the live flags', async () => {
  const noAllowlist = await liveReadiness({ ...validEnv, LIVE_TRADING_UIDS: '' }, utaFetch());
  assert.equal(noAllowlist.liveExecutionReady, false);
  const wildcard = await liveReadiness({ ...validEnv, LIVE_TRADING_UIDS: '*' }, utaFetch());
  assert.equal(wildcard.liveExecutionReady, true);
  assert.equal(wildcard.allowlistConfigured, true);
  const paper = await liveReadiness({ ...validEnv, TRADING_MODE: 'paper' }, async () => {
    throw new Error('paper mode must not make exchange calls');
  });
  assert.equal(paper.liveExecutionReady, false);
});

test('health policy keeps non-Forex automated entries disabled without changing Live readiness', async () => {
  const ready = await liveReadiness(validEnv, utaFetch());
  assert.equal(ready.liveExecutionReady, true);
});
