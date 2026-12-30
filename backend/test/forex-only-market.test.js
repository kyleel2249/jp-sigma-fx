import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as instruments } from '../functions/api/market/instruments.js';
import { onRequestGet as tickers } from '../functions/api/market/tickers.js';
import { onRequestGet as klines } from '../functions/api/market/klines.js';
import { isListedForexPerpetual } from '../functions/_lib/forex-market.js';

// Fixtures are hand-written to match Bitget's documented v2 shapes; they are NOT captured live responses.
const get = (handler, url) => handler({ request: new Request(url), env: {} });

async function withUpstream(payload, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response(JSON.stringify(payload)); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

const contract = (symbol) => ({
  symbol, baseCoin: symbol.slice(0, -4), quoteCoin: 'USDT', symbolStatus: 'normal', symbolType: 'perpetual',
  pricePlace: '5', priceEndStep: '1', volumePlace: '0', sizeMultiplier: '1', minTradeNum: '1', maxMarketOrderQty: '100000', minTradeUSDT: '5', maxLever: '50',
});

test('approved instrument predicate includes Gold and drops tokenised gold and unapproved products', () => {
  for (const s of ['GBPUSDUSDT', 'gbpusdusdt', 'XAUUSDT']) assert.equal(isListedForexPerpetual(s), true, s);
  for (const s of ['EURUSDUSDT', 'USDJPYUSDT']) assert.equal(isListedForexPerpetual(s), false, s);
  for (const s of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUTUSDT', 'USDUSDT', '', null]) assert.equal(isListedForexPerpetual(s), false, String(s));
});

test('instruments lists GBPUSD and Gold perpetuals', async () => {
  const payload = { code: '00000', data: ['BTCUSDT', 'EURUSDUSDT', 'XAUUSDT', 'GBPUSDUSDT', 'SOLUSDT', 'USDUSDT'].map(contract) };
  await withUpstream(payload, async () => {
    const res = await get(instruments, 'https://x/api/market/instruments?exchange=bitget');
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.policy, 'forex_and_gold');
    assert.deepEqual(j.symbols, ['XAUUSDT', 'GBPUSDUSDT']);
    assert.deepEqual(j.instruments.map((i) => i.symbol), ['XAUUSDT', 'GBPUSDUSDT']);
    assert.equal(j.catalogueCount, 6);
  });
});

test('ticker list includes GBPUSD and Gold; a legacy non-target symbol stays exit-pricing-only', async () => {
  const payload = { code: '00000', data: [
    { symbol: 'BTCUSDT', lastPr: '60000', change24h: '0.01' },
    { symbol: 'GBPUSDUSDT', lastPr: '1.27', change24h: '0.001' },
    { symbol: 'EURUSDUSDT', lastPr: '1.08', change24h: '0.001' },
    { symbol: 'XAUUSDT', lastPr: '2400', change24h: '0' },
  ] };
  await withUpstream(payload, async () => {
    const list = await (await get(tickers, 'https://x/api/market/tickers?exchange=bitget')).json();
    assert.deepEqual(list.tickers.map((t) => t.symbol), ['GBPUSDUSDT', 'XAUUSDT']);
    const legacy = await (await get(tickers, 'https://x/api/market/tickers?exchange=bitget&symbol=BTCUSDT')).json();
    assert.equal(legacy.exitPricingOnly, true);
    assert.equal(legacy.tickers[0].symbol, 'BTCUSDT');
  });
});

test('klines accept GBPUSD and Gold but refuse tokenised gold and other instruments', async () => {
  await withUpstream({ code: '00000', data: [['1700000000000', '1.08', '1.09', '1.07', '1.085', '10', '10']] }, async (calls) => {
    for (const symbol of ['BTCUSDT', 'XAUTUSDT', 'SOLUSDT', 'EURUSDUSDT', 'USDJPYUSDT']) {
      assert.equal((await get(klines, `https://x/api/market/klines?exchange=bitget&symbol=${symbol}&interval=15m`)).status, 400, symbol);
    }
    assert.equal(calls.length, 0);
    const ok = await get(klines, 'https://x/api/market/klines?exchange=bitget&symbol=GBPUSDUSDT&interval=15m');
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).candles.length, 1);
    const gold = await get(klines, 'https://x/api/market/klines?exchange=bitget&symbol=XAUUSDT&interval=15m');
    assert.equal(gold.status, 200);
    const goldBody = await gold.json();
    assert.equal(goldBody.symbol, 'XAUUSDT');
    assert.equal(goldBody.candles.length, 1);
  });
});
