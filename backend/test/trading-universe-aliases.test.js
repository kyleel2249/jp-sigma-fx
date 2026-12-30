import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalSymbol, isForexPerpetualSymbol, isTradableSymbol, normalizeSymbols, toMarketSymbol } from '../functions/_lib/trading-universe.js';

test('GBPUSDT is a legacy alias and XAUUSDT is the approved Gold perpetual', () => {
  assert.equal(canonicalSymbol('GBPUSDT'), 'GBPUSDUSDT');
  assert.equal(canonicalSymbol('EURUSDT'), 'EURUSDT');
  assert.equal(canonicalSymbol('BRLUSDT'), 'BRLUSDT');
  assert.deepEqual(normalizeSymbols(['GBPUSDT', 'EURUSDT', 'BRLUSDT']), ['GBPUSDUSDT']);
  assert.deepEqual(normalizeSymbols(['XAUUSDT', 'GBPUSDUSDT']), ['GBPUSDUSDT', 'XAUUSDT']);
  assert.equal(isForexPerpetualSymbol('GBPUSDT'), true);
  assert.equal(isForexPerpetualSymbol('GBPUSDUSDT'), true);
  assert.equal(isForexPerpetualSymbol('XAUUSDT'), true);
  for (const symbol of ['EURUSDT', 'EURUSDUSDT', 'BRLUSDT', 'USDBRLUSDT', 'BTCUSDT', 'XAUTUSDT'])
    assert.equal(isForexPerpetualSymbol(symbol), false, symbol);
});

test('other FX pairs remain contextual market data only and are not tradable', () => {
  assert.equal(toMarketSymbol('BRLUSDT'), 'USD/BRL');
  assert.equal(toMarketSymbol('EURUSDT'), 'EUR/USD');
  assert.equal(toMarketSymbol('USDJPYUSDT'), 'USD/JPY');
  assert.equal(isTradableSymbol('BRLUSDT', ['USDBRLUSDT']), false);
  assert.equal(isTradableSymbol('USDBRLUSDT', ['USDBRLUSDT']), false);
  assert.equal(isTradableSymbol('EURUSDUSDT', ['EURUSDUSDT']), false);
  assert.equal(isTradableSymbol('GBPUSDUSDT', ['GBPUSDUSDT']), true);
});
