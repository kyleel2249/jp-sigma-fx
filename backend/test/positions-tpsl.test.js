import test from 'node:test';
import assert from 'node:assert/strict';
import { trailingProfitStopLossAllowed } from '../functions/api/positions.js';

test('TPSL locks net profit for a long and remains behind mark', () => {
  const position = { entryPrice: 100, markPrice: 102, stopLoss: 0 };
  assert.equal(trailingProfitStopLossAllowed('LONG', 101, position), true);
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.1, position), false);
  assert.equal(trailingProfitStopLossAllowed('LONG', 102, position), false);
});

test('TPSL locks net profit for a short and remains behind mark', () => {
  const position = { entryPrice: 100, markPrice: 98, stopLoss: 0 };
  assert.equal(trailingProfitStopLossAllowed('SHORT', 99, position), true);
  assert.equal(trailingProfitStopLossAllowed('SHORT', 99.9, position), false);
  assert.equal(trailingProfitStopLossAllowed('SHORT', 98, position), false);
});

test('TPSL may only tighten an existing stop, never loosen it', () => {
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.9, {
    entryPrice: 100, markPrice: 102, stopLoss: 100.8,
  }), true);
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.7, {
    entryPrice: 100, markPrice: 102, stopLoss: 100.8,
  }), false);
  assert.equal(trailingProfitStopLossAllowed('SHORT', 99.1, {
    entryPrice: 100, markPrice: 98, stopLoss: 99.2,
  }), true);
  assert.equal(trailingProfitStopLossAllowed('SHORT', 99.3, {
    entryPrice: 100, markPrice: 98, stopLoss: 99.2,
  }), false);
});

test('the entry stop trails: an existing stop may tighten inside the loss zone, never loosen', () => {
  const p = { entryPrice: 100, markPrice: 100.5, stopLoss: 99 };
  assert.equal(trailingProfitStopLossAllowed('LONG', 99.5, p), false, 'profit TPSL cannot be placed in the loss zone');
  assert.equal(trailingProfitStopLossAllowed('LONG', 98.5, p), false, 'never loosens');
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.6, p), false, 'stays behind the mark');
  const s = { entryPrice: 100, markPrice: 99.5, stopLoss: 101 };
  assert.equal(trailingProfitStopLossAllowed('SHORT', 100.5, s), false, 'profit TPSL cannot be placed in the loss zone');
  assert.equal(trailingProfitStopLossAllowed('SHORT', 101.5, s), false);
});


test('profit TPSL must clear round-trip costs plus the rounding margin even when tightening an existing stop', () => {
  const long = { entryPrice: 100, markPrice: 102, stopLoss: 100.8 };
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.22, long), false);
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.24, long), false, 'cannot loosen existing stop');
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.9, long), true);
  const short = { entryPrice: 100, markPrice: 98, stopLoss: 99.2 };
  assert.equal(trailingProfitStopLossAllowed('SHORT', 99.78, short), false);
  assert.equal(trailingProfitStopLossAllowed('SHORT', 99.1, short), true);
});
