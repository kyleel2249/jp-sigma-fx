import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalSymbol, isForexPerpetualSymbol, isTradableSymbol, normalizeSymbols, toMarketSymbol } from '../functions/_lib/trading-universe.js';

test('legacy FX aliases map to the exact Bitget contracts', () => {
  assert.equal(canonicalSymbol('GBPUSDT'), 'GBPUSDUSDT');
  assert.equal(canonicalSymbol('EURUSDT'), 'EURUSDUSDT');
  assert.equal(canonicalSymbol('BRLUSDT'), 'USDBRLUSDT');
  assert.deepEqual(normalizeSymbols(['GBPUSDT', 'EURUSDT', 'BRLUSDT']), ['GBPUSDUSDT', 'EURUSDUSDT', 'USDBRLUSDT']);
});

test('inverse USD/BRL contract direction is preserved as USD/BRL', () => {
  assert.equal(canonicalSymbol('BRLUSDT'), 'USDBRLUSDT');
  assert.equal(isForexPerpetualSymbol('BRLUSDT'), true);
  assert.equal(isForexPerpetualSymbol('USDBRLUSDT'), true);
  assert.equal(isTradableSymbol('BRLUSDT', ['USDBRLUSDT']), true);
  assert.equal(isTradableSymbol('BRLUSDT', ['BRLUSDT']), true);
  assert.equal(toMarketSymbol('BRLUSDT'), 'USD/BRL');
  assert.equal(toMarketSymbol('EURUSDT'), 'EUR/USD');
});
