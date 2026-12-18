import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as orders } from '../functions/api/orders.js';
import { onRequestGet as history } from '../functions/api/positions/history.js';

// Open access: any bearer value runs as the identity configured in DEFAULT_USER_ID.
const authorization = 'Bearer open-access';

const env = {
  DEFAULT_USER_ID: 'u1', TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: 'u1',
  BYBIT_API_KEY: 'k', BYBIT_API_SECRET: 's', BYBIT_BASE_URL: 'https://api-testnet.bybit.com',
  BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p',
};

async function withFetch(run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const body = { code: '00000', data: { list: [] } };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  try { return await run(calls); } finally { globalThis.fetch = real; }
}

test('a live Bybit order is refused before any exchange call', () => withFetch(async (calls) => {
  const body = JSON.stringify({ clientOrderId: 'abcd-1234-efgh', exchange: 'bybit', symbol: 'GBPUSDUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2, requestedMode: 'live' });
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
