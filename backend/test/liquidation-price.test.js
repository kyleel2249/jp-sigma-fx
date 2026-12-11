import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBitgetPositions } from '../functions/_lib/positions.js';

test('open positions carry the exchange liquidation price, and a missing or zero one is null', () => {
  const body = { code: '00000', data: [
    { symbol: 'EURUSDUSDT', holdSide: 'long', total: '10', openPriceAvg: '1.08', markPrice: '1.081', liquidationPrice: '1.0212', leverage: '20' },
    { symbol: 'GBPUSDUSDT', holdSide: 'short', total: '5', openPriceAvg: '1.27', markPrice: '1.27', liquidationPrice: '0' },
  ] };
  const [a, b] = normalizeBitgetPositions(body);
  assert.equal(a.liquidationPrice, 1.0212);
  assert.equal(b.liquidationPrice, null);
});
