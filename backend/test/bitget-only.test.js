import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as orders } from '../functions/api/orders.js';
import { onRequestGet as history } from '../functions/api/positions/history.js';

// A real RS256 token verified against a stubbed Google key set; every outgoing request is recorded.
const PID = 'demo-project';
const b64u = (v) => Buffer.from(v).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
const sec = Math.floor(Date.now() / 1000);
const head = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
const claims = b64u(JSON.stringify({ aud: PID, iss: `https://securetoken.google.com/${PID}`, sub: 'u1', iat: sec - 10, exp: sec + 3600 }));
const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${head}.${claims}`));
const authorization = `Bearer ${head}.${claims}.${b64u(signature)}`;

const env = {
  FIREBASE_PROJECT_ID: PID, TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: 'u1',
  BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's', BYBIT_BASE_URL: 'https://api-testnet.bybit.com',
  BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p',
};

async function withFetch(run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const body = String(url).includes('googleapis') ? { keys: [jwk] } : { code: '00000', data: { list: [] } };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  try { return await run(calls); } finally { globalThis.fetch = real; }
}

test('a live Bybit order is refused before any exchange call', () => withFetch(async (calls) => {
  const body = JSON.stringify({ clientOrderId: 'abcd-1234-efgh', exchange: 'bybit', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2, requestedMode: 'live' });
  const r = await orders({ request: new Request('https://x/api/orders', { method: 'POST', body, headers: { authorization } }), env });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'unsupported_exchange');
  assert.ok(calls.every((u) => !u.includes('bybit') && !u.includes('bitget')));
}));

test('closed-position history can be read for the whole Bitget account', () => withFetch(async (calls) => {
  const r = await history({ request: new Request('https://x/api/positions/history?exchange=bitget&startTime=5', { headers: { authorization } }), env });
  assert.equal(r.status, 200);
  const url = calls.find((u) => u.includes('history-position'));
  assert.ok(url.includes('limit=100') && url.includes('startTime=5') && !url.includes('symbol='));
}));
