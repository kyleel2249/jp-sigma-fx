import test from 'node:test';
import assert from 'node:assert/strict';
import * as ex from '../functions/_lib/exchanges.js';

// Fixtures are hand-written to match the documented response shapes; they are NOT captured live responses.
test('bitget klines normalised', () => {
  const c = ex.normalizeBitgetKlines({ code: '00000', data: [['2000', '2', '3', '1', '2.5', '10', '25'], ['1000', '1', '2', '0.5', '1.5', '8', '12']] });
  assert.equal(c.length, 2);
  assert.equal(c[0].t, 1000);
});
test('invalid OHLC rows and zero-price tickers are rejected', () => {
  const bitget = ex.normalizeBitgetKlines({ code: '00000', data: [
    ['1000', '0', '0', '0', '0', '0'],
    ['2000', '10', '12', '9', '11', '5'],
  ] });
  assert.equal(bitget.length, 1);
  assert.equal(bitget[0].t, 2000);
  assert.deepEqual(ex.normalizeBitgetTickers({ code: '00000', data: [
    { symbol: 'BTCUSDT', lastPr: '0' }, { symbol: 'ETHUSDT', lastPr: '100' },
  ] }).map((x) => x.symbol), ['ETHUSDT']);
});
test('tickers normalised and error envelopes return null', () => {
  const t = ex.normalizeBitgetTickers({ code: '00000', data: [{ symbol: 'SOLUSDT', lastPr: '140.5', change24h: '0.012', fundingRate: '0.0001', baseVolume: '5' }] });
  assert.equal(t[0].last, 140.5);
  assert.ok(Math.abs(t[0].change24hPct - 1.2) < 1e-9);
  assert.equal(ex.normalizeBitgetTickers({ code: '40001' }), null);
  const g = ex.normalizeBitgetTickers({ code: '00000', data: [{ symbol: 'ETHUSDT', lastPr: '3300', change24h: '-0.02', fundingRate: '0.00005', baseVolume: '9' }] });
  assert.equal(g[0].symbol, 'ETHUSDT');
});
test('symbol validation blocks injection', () => {
  assert.equal(ex.isValidSymbol('BTCUSDT'), true);
  assert.equal(ex.isValidSymbol('BTCUSDT&category=spot'), false);
  assert.equal(ex.isValidSymbol('btc'), false);
});
