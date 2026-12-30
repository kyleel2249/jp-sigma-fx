import test from 'node:test';
import assert from 'node:assert/strict';
import * as ex from '../functions/_lib/exchanges.js';
import { onRequestGet as orderbook } from '../functions/api/market/orderbook.js';

// Fixtures are hand-written to match the documented shapes; they are NOT captured live responses.
test('bitget orderbook is normalised and junk levels are dropped', () => {
  const b = ex.normalizeBitgetOrderbook({ code: '00000', data: { bids: [['10', '1'], ['bad', '1']], asks: [['11', '2']] } });
  assert.equal(b.bids.length, 1);
  assert.equal(b.asks[0].p, 11);
  assert.equal(ex.normalizeBitgetOrderbook({ code: '40001' }), null);
});

test('orderbook validates input before any upstream call', async () => {
  const mk = (u) => ({ headers: new Headers(), url: u });
  assert.equal((await orderbook({ request: mk('https://x/api/market/orderbook?exchange=bitget&symbol=BTC%26x'), env: {} })).status, 400);
  assert.equal((await orderbook({ request: mk('https://x/api/market/orderbook?exchange=kraken&symbol=GBPUSDUSDT'), env: {} })).status, 400);
});

test('orderbook refuses unapproved contracts without calling Bitget', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{}'); };
  try {
    for (const symbol of ['SOLUSDT', 'BTCUSDT', 'XAUTUSDT', 'USDUSDT']) {
      const res = await orderbook({ request: { headers: new Headers(), url: `https://x/api/market/orderbook?exchange=bitget&symbol=${symbol}` }, env: {} });
      assert.equal(res.status, 400, symbol);
    }
    assert.equal(calls, 0);
  } finally { globalThis.fetch = realFetch; }
});

test('Gold orderbook is accepted as a supported instrument', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ code: '00000', data: { bids: [['2400', '1']], asks: [['2401', '1']] } }));
  try {
    const res = await orderbook({ request: { headers: new Headers(), url: 'https://x/api/market/orderbook?exchange=bitget&symbol=XAUUSDT' }, env: {} });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).symbol, 'XAUUSDT');
  } finally { globalThis.fetch = realFetch; }
});

test('orderbook proxies a mocked upstream and caps depth', async () => {
  const realFetch = globalThis.fetch;
  let called = '';
  globalThis.fetch = async (url) => {
    called = String(url);
    return new Response(JSON.stringify({ code: '00000', data: { bids: [['100', '1'], ['99', '1'], ['98', '1']], asks: [['101', '1'], ['102', '1'], ['103', '1']] } }));
  };
  try {
    const res = await orderbook({ request: { headers: new Headers(), url: 'https://x/api/market/orderbook?exchange=bitget&symbol=GBPUSDUSDT&limit=2' }, env: {} });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.bids.length, 2);
    assert.equal(j.asks.length, 2);
    assert.match(called, /api\/v2\/mix\/market\/merge-depth\?symbol=GBPUSDUSDT&productType=USDT-FUTURES&limit=2/);
  } finally { globalThis.fetch = realFetch; }
});
