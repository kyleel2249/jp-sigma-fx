import test from 'node:test';
import assert from 'node:assert/strict';
import { protectiveStopAllowed, trailingStopAllowed } from '../functions/api/positions.js';
import { validatePartialClose } from '../functions/api/positions/partial-close.js';

const long = { entryPrice: 100, markPrice: 103, stopLoss: 99 };

test('the entry stop is a trailing profit stop-loss: it tightens from the structural level into profit, never loosens', () => {
  assert.equal(trailingStopAllowed('LONG', 99.5, long), false, 'profit TPSL cannot remain in the loss zone');
  assert.equal(trailingStopAllowed('LONG', 100.05, long), false);
  assert.equal(trailingStopAllowed('LONG', 100.2, long), false, 'must clear costs and rounding margin');
  assert.equal(trailingStopAllowed('LONG', 100.24, long), true);
  assert.equal(trailingStopAllowed('SHORT', 99.7, { entryPrice: 100, markPrice: 97, stopLoss: 101 }), true);
  assert.equal(trailingStopAllowed('SHORT', 101.5, { entryPrice: 100, markPrice: 97, stopLoss: 101 }), false, 'never loosens');
  const bare = { ...long, stopLoss: null };
  assert.equal(trailingStopAllowed('LONG', 99.5, bare), false, 'with no stop at all, a new trailing stop must lock profit');
  assert.equal(trailingStopAllowed('LONG', 100.05, bare), false, 'inside the fee band');
  assert.equal(trailingStopAllowed('LONG', 100.2, bare), false);
  assert.equal(trailingStopAllowed('LONG', 100.24, bare), true);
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
  const body = { exchange: 'bitget', symbol: 'SOLUSDT', side: 'LONG', size: '1', clientOrderId: 'abcdefgh12' };
  assert.equal(validatePartialClose(body).full, false);
  assert.equal(validatePartialClose({ ...body, full: true }).full, true);
});
