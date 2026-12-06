import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHistoryPath } from '../functions/_lib/bitget-history.js';
import { onRequestGet as fills } from '../functions/api/history/fills.js';
import { onRequestGet as bills } from '../functions/api/history/bills.js';
import { onRequestGet as account } from '../functions/api/history/account.js';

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
  BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p',
};
const get = (url, e = env, auth = authorization) => new Request(url, { headers: auth ? { authorization: auth } : {} });

async function withFetch(bitgetBody, run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(String(url).includes('googleapis') ? { keys: [jwk] } : bitgetBody), { status: 200 });
  };
  try { return await run(calls); } finally { globalThis.fetch = real; }
}

test('only whitelisted, validated parameters reach Bitget', () => {
  const ok = buildHistoryPath('fills', new URL('https://x/?startTime=5&endTime=9&limit=100&idLessThan=77&evil=1').searchParams);
  assert.equal(ok.path, '/api/v2/mix/order/fill-history?productType=USDT-FUTURES&startTime=5&endTime=9&limit=100&idLessThan=77');
  assert.equal(buildHistoryPath('fills', new URL('https://x/?limit=101').searchParams).error, 'invalid_limit');
  assert.equal(buildHistoryPath('fills', new URL('https://x/?startTime=1;drop').searchParams).error, 'invalid_startTime');
  assert.equal(buildHistoryPath('bills', new URL('https://x/?coin=BTC').searchParams).error, 'invalid_coin');
  assert.equal(buildHistoryPath('bills', new URL('https://x/?coin=USDT').searchParams).ok, true);
  assert.equal(buildHistoryPath('account', new URL('https://x/?startTime=1').searchParams).path, '/api/v2/mix/account/accounts?productType=USDT-FUTURES');
  assert.equal(buildHistoryPath('nope', new URL('https://x/').searchParams).error, 'unknown_history_kind');
});

test('fills are passed through unchanged with a signed read-only request', () => withFetch({ code: '00000', data: { fillList: [{ tradeId: '1' }], endId: '1' } }, async (calls) => {
  const r = await fills({ request: get('https://x/api/history/fills?startTime=5&endTime=9&limit=100'), env });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.payload.data.fillList[0].tradeId, '1');
  const call = calls.find((c) => c.url.includes('fill-history'));
  assert.ok(call.url.includes('startTime=5') && call.url.includes('limit=100'));
  assert.ok(call.init.headers['ACCESS-SIGN'] || call.init.headers['access-sign'] || Object.keys(call.init.headers).some((h) => /sign/i.test(h)));
}));

test('an unauthenticated caller and a user not authorised for Live reach no exchange endpoint', () => withFetch({ code: '00000', data: [] }, async (calls) => {
  const none = await account({ request: get('https://x/api/history/account', env, null), env });
  assert.equal(none.status, 401);
  const denied = await account({ request: get('https://x/api/history/account'), env: { ...env, LIVE_TRADING_UIDS: 'someone-else' } });
  assert.equal(denied.status, 403);
  assert.ok(calls.every((c) => !c.url.includes('bitget')));
}));

test('a Bitget error is surfaced with its code and never as ok', () => withFetch({ code: '40012', msg: 'apikey/password is incorrect' }, async () => {
  const r = await bills({ request: get('https://x/api/history/bills?coin=USDT'), env });
  assert.equal(r.status, 502);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.equal(j.error, 'bitget_40012');
}));
