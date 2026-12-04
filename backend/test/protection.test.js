import test from 'node:test';
import assert from 'node:assert/strict';
import { protectiveStopAllowed, trailingStopAllowed } from '../functions/api/positions.js';
import { validatePartialClose } from '../functions/api/positions/partial-close.js';

const long = { entryPrice: 100, markPrice: 103, stopLoss: 99 };

test('a trailing stop is never placed in loss, even when it would tighten the structural stop', () => {
  assert.equal(trailingStopAllowed('LONG', 99.5, long), false);
  assert.equal(trailingStopAllowed('LONG', 100.05, long), false, 'inside the fee band');
  assert.equal(trailingStopAllowed('LONG', 100.2, long), true);
  assert.equal(trailingStopAllowed('SHORT', 100.5, { entryPrice: 100, markPrice: 97, stopLoss: 101 }), false);
});

test('a protective stop is only accepted for a position without one, on the loss side', () => {
  const bare = { entryPrice: 100, markPrice: 100, stopLoss: null };
  assert.equal(protectiveStopAllowed('LONG', 99, bare), true);
  assert.equal(protectiveStopAllowed('SHORT', 101, bare), true);
  assert.equal(protectiveStopAllowed('LONG', 101, bare), false);
  assert.equal(protectiveStopAllowed('LONG', 50, bare), false, 'too far to protect anything');
  assert.equal(protectiveStopAllowed('LONG', 98, long), false, 'never replaces an existing stop');
});

test('a full close must be requested explicitly', () => {
  const body = { exchange: 'bitget', symbol: 'BTCUSDT', side: 'LONG', size: '1', clientOrderId: 'abcdefgh12' };
  assert.equal(validatePartialClose(body).full, false);
  assert.equal(validatePartialClose({ ...body, full: true }).full, true);
});
