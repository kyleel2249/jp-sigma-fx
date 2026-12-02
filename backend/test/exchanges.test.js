import test from 'node:test';
import assert from 'node:assert/strict';
import * as ex from '../functions/_lib/exchanges.js';

// Fixtures are hand-written to match the documented response shapes; they are NOT captured live responses.
test('bybit klines are normalised ascending', () => {
  const body = { retCode: 0, result: { list: [['2000', '2', '3', '1', '2.5', '10', '25'], ['1000', '1', '2', '0.5', '1.5', '8', '12']] } };
  const c = ex.normalizeBybitKlines(body);
  assert.deepEqual(c.map((x) => x.t), [1000, 2000]);
  assert.equal(c[1].c, 2.5);
});
test('bitget klines normalised', () => {
  const c = ex.normalizeBitgetKlines({ code: '00000', data: [['2000', '2', '3', '1', '2.5', '10', '25'], ['1000', '1', '2', '0.5', '1.5', '8', '12']] });
  assert.equal(c.length, 2);
  assert.equal(c[0].t, 1000);
});
test('invalid OHLC rows and zero-price tickers are rejected', () => {
  const bybit = ex.normalizeBybitKlines({ retCode: 0, result: { list: [
    ['1000', '0', '0', '0', '0', '0'],
    ['2000', '10', '8', '9', '11', '5'],
    ['3000', '10', '12', '9', '11', '5'],
  ] } });
  assert.equal(bybit.length, 1);
  assert.equal(bybit[0].t, 3000);
  const bitget = ex.normalizeBitgetKlines({ code: '00000', data: [
    ['1000', '0', '0', '0', '0', '0'],
    ['2000', '10', '12', '9', '11', '5'],
  ] });
  assert.equal(bitget.length, 1);
  assert.equal(bitget[0].t, 2000);
  assert.deepEqual(ex.normalizeBybitTickers({ retCode: 0, result: { list: [
    { symbol: 'BTCUSDT', lastPrice: '0' }, { symbol: 'ETHUSDT', lastPrice: '100' },
  ] } }).map((x) => x.symbol), ['ETHUSDT']);
  assert.deepEqual(ex.normalizeBitgetTickers({ code: '00000', data: [
    { symbol: 'BTCUSDT', lastPr: '0' }, { symbol: 'ETHUSDT', lastPr: '100' },
  ] }).map((x) => x.symbol), ['ETHUSDT']);
});
test('tickers normalised and error envelopes return null', () => {
  const t = ex.normalizeBybitTickers({ retCode: 0, result: { list: [{ symbol: 'BTCUSDT', lastPrice: '94000.5', price24hPcnt: '0.012', fundingRate: '0.0001', volume24h: '5' }] } });
  assert.equal(t[0].last, 94000.5);
  assert.ok(Math.abs(t[0].change24hPct - 1.2) < 1e-9);
  assert.equal(ex.normalizeBybitTickers({ retCode: 10001 }), null);
  assert.equal(ex.normalizeBitgetTickers({ code: '40001' }), null);
  const g = ex.normalizeBitgetTickers({ code: '00000', data: [{ symbol: 'ETHUSDT', lastPr: '3300', change24h: '-0.02', fundingRate: '0.00005', baseVolume: '9' }] });
  assert.equal(g[0].symbol, 'ETHUSDT');
});
test('symbol validation blocks injection', () => {
  assert.equal(ex.isValidSymbol('BTCUSDT'), true);
  assert.equal(ex.isValidSymbol('BTCUSDT&category=spot'), false);
  assert.equal(ex.isValidSymbol('btc'), false);
});
