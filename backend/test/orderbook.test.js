import test from 'node:test';
import assert from 'node:assert/strict';
import * as ex from '../functions/_lib/exchanges.js';
import { onRequestGet as orderbook } from '../functions/api/market/orderbook.js';

// Fixtures are hand-written to match the documented shapes; they are NOT captured live responses.
test('bybit orderbook is normalised and bad envelopes return null', () => {
  const b = ex.normalizeBybitOrderbook({ retCode: 0, result: { b: [['100', '2'], ['99.5', '3']], a: [['100.5', '1'], ['101', '4']] } });
  assert.deepEqual(b.bids[0], { p: 100, q: 2 });
  assert.deepEqual(b.asks[1], { p: 101, q: 4 });
  assert.equal(ex.normalizeBybitOrderbook({ retCode: 10001 }), null);
  assert.equal(ex.normalizeBybitOrderbook({ retCode: 0, result: { b: 'x', a: [] } }), null);
});

test('bitget orderbook is normalised and junk levels are dropped', () => {
  const b = ex.normalizeBitgetOrderbook({ code: '00000', data: { bids: [['10', '1'], ['bad', '1']], asks: [['11', '2']] } });
  assert.equal(b.bids.length, 1);
  assert.equal(b.asks[0].p, 11);
  assert.equal(ex.normalizeBitgetOrderbook({ code: '40001' }), null);
});

test('orderbook validates input before any upstream call', async () => {
  const mk = (u) => ({ headers: new Headers(), url: u });
  assert.equal((await orderbook({ request: mk('https://x/api/market/orderbook?exchange=bybit&symbol=BTC%26x'), env: {} })).status, 400);
  assert.equal((await orderbook({ request: mk('https://x/api/market/orderbook?exchange=kraken&symbol=BTCUSDT'), env: {} })).status, 400);
});

test('orderbook proxies a mocked upstream and caps depth', async () => {
  const realFetch = globalThis.fetch;
  let called = '';
  globalThis.fetch = async (url) => {
    called = String(url);
    return new Response(JSON.stringify({ retCode: 0, result: { b: [['100', '1'], ['99', '1'], ['98', '1']], a: [['101', '1'], ['102', '1'], ['103', '1']] } }));
  };
  try {
    const res = await orderbook({ request: { headers: new Headers(), url: 'https://x/api/market/orderbook?exchange=bybit&symbol=BTCUSDT&limit=2' }, env: {} });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.bids.length, 2);
    assert.equal(j.asks.length, 2);
    assert.match(called, /v5\/market\/orderbook\?category=linear&symbol=BTCUSDT&limit=2/);
  } finally { globalThis.fetch = realFetch; }
});
