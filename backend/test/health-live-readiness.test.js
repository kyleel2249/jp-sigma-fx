import test from 'node:test';
import assert from 'node:assert/strict';
import { liveReadiness } from '../functions/api/health.js';

const validEnv = {
  TRADING_MODE: 'live',
  LIVE_TRADING_ENABLED: 'true',
  LIVE_TRADING_UIDS: 'authorised-account',
  BITGET_API_KEY: 'test-key',
  BITGET_SECRET_KEY: 'test-secret',
  BITGET_API_PASSPHRASE: 'test-passphrase',
};

test('live readiness requires authenticated production Bitget access and an allowlist', async () => {
  const ready = await liveReadiness(validEnv, async () => new Response(
    JSON.stringify({ code: '00000', data: [] }), { status: 200 },
  ));
  assert.equal(ready.liveExecutionReady, true);
  assert.equal(ready.bitgetApiAuthenticated, true);
  assert.equal(ready.liveExchange, 'bitget');
});

test('live readiness fails closed when Bitget authentication or endpoint is invalid', async () => {
  const rejected = await liveReadiness(validEnv, async () => new Response(
    JSON.stringify({ code: '40009', data: [] }), { status: 200 },
  ));
  assert.equal(rejected.liveExecutionReady, false);
  assert.equal(rejected.bitgetApiAuthenticated, false);

  const wrongEndpoint = await liveReadiness({
    ...validEnv, BITGET_BASE_URL: 'https://api-testnet.bitget.com',
  }, async () => { throw new Error('must not call untrusted endpoint'); });
  assert.equal(wrongEndpoint.liveExecutionReady, false);
});

test('live readiness needs a non-empty allowlist (UID or *) and the live flags', async () => {
  const noAllowlist = await liveReadiness({
    ...validEnv, LIVE_TRADING_UIDS: '',
  }, async () => new Response(JSON.stringify({ code: '00000', data: [] }), { status: 200 }));
  assert.equal(noAllowlist.liveExecutionReady, false);

  const wildcard = await liveReadiness({
    ...validEnv, LIVE_TRADING_UIDS: '*',
  }, async () => new Response(JSON.stringify({ code: '00000', data: [] }), { status: 200 }));
  assert.equal(wildcard.liveExecutionReady, true);
  assert.equal(wildcard.allowlistConfigured, true);

  const paper = await liveReadiness({
    ...validEnv, TRADING_MODE: 'paper',
  }, async () => { throw new Error('paper mode must not make exchange calls'); });
  assert.equal(paper.liveExecutionReady, false);
});
