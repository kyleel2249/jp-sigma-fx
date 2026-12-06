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
  assert.equal(trailingProfitStopLossAllowed('LONG', 99.5, p), true, 'risk shrinks before profit');
  assert.equal(trailingProfitStopLossAllowed('LONG', 98.5, p), false, 'never loosens');
  assert.equal(trailingProfitStopLossAllowed('LONG', 100.6, p), false, 'stays behind the mark');
  const s = { entryPrice: 100, markPrice: 99.5, stopLoss: 101 };
  assert.equal(trailingProfitStopLossAllowed('SHORT', 100.5, s), true);
  assert.equal(trailingProfitStopLossAllowed('SHORT', 101.5, s), false);
});
