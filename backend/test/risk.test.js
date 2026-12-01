import test from 'node:test';
import assert from 'node:assert/strict';
import { limitsFromEnv, validateOrder } from '../functions/_lib/risk.js';

const weekday = new Date('2026-12-02T10:00:00Z'); // Wednesday
const saturday = new Date('2026-12-05T10:00:00Z');
const limits = limitsFromEnv({});
const base = { clientOrderId: 'abcd-1234-efgh', symbol: 'BTCUSDT', exchange: 'bybit', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.45, slPercent: 0.2 };

test('valid order passes', () => assert.equal(validateOrder(base, limits, weekday).ok, true));
test('weekend blocked', () => assert.equal(validateOrder(base, limits, saturday).ok, false));
test('bad fields collected', () => {
  const r = validateOrder({ ...base, symbol: 'btc usdt', side: 'X', capitalUsd: 0.5, leverage: 100, slPercent: 9 }, limits, weekday);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 5);
});
test('reward-to-risk enforced', () => assert.equal(validateOrder({ ...base, tpPercent: 0.1 }, limits, weekday).ok, false));
test('non-object body rejected', () => assert.equal(validateOrder(null, limits, weekday).ok, false));
test('env limits override defaults', () => {
  const l = limitsFromEnv({ MAX_CAPITAL_USD: '5' });
  assert.equal(validateOrder(base, l, weekday).ok, false);
});
