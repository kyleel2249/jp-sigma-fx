import test from 'node:test';
import assert from 'node:assert/strict';
import { probeBitget, classifyBitgetFailure } from '../functions/_lib/bitget-net.js';

test('signed Bitget connectivity probe uses UTA v3 account settings', async () => {
  const calls = [];
  const env = { BITGET_BASE_URL: 'https://api.bitget.com', BITGET_API_KEY: 'key', BITGET_SECRET_KEY: 'secret', BITGET_API_PASSPHRASE: 'pass' };
  const result = await probeBitget(env, { fetchImpl: async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers || {} });
    if (String(url).includes('/api/v2/public/time')) return new Response(JSON.stringify({ code: '00000', data: { serverTime: String(Date.now()) } }), { status: 200 });
    return new Response(JSON.stringify({ code: '00000', data: { accountMode: 'uta' } }), { status: 200 });
  }});
  assert.equal(result.publicReachable, true);
  assert.equal(result.signed.authenticated, true);
  assert.ok(calls.some(x => x.url.includes('/api/v3/account/settings')));
  assert.ok(calls.every(x => !x.url.includes('/api/v2/mix/position/all-position')));
});

test('Bitget 40084 reports UTA account or endpoint mismatch without stale Classic-key advice', () => {
  const failure = classifyBitgetFailure({ httpStatus: 400, code: '40084' });
  assert.equal(failure.reason, 'uta_account_or_endpoint_mismatch');
  assert.match(failure.action, /Existing keys should gain UTA access/);
});
