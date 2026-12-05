import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBitgetInstruments } from '../functions/_lib/instruments.js';
import { normalizeBitgetPositions } from '../functions/_lib/positions.js';
import { sanitizeSyncedOrder } from '../functions/api/ledger/sync.js';

test('bitget instruments derive tick size from pricePlace and priceEndStep', () => {
  const out = normalizeBitgetInstruments({
    code: '00000',
    data: [
      { symbol: 'ETHUSDT', baseCoin: 'ETH', quoteCoin: 'USDT', symbolStatus: 'normal', symbolType: 'perpetual', pricePlace: '2', priceEndStep: '1', volumePlace: '2', sizeMultiplier: '0.01', minTradeNum: '0.01', maxMarketOrderQty: '1000', minTradeUSDT: '5', maxLever: '125' },
      { symbol: 'XYZUSDT', baseCoin: 'XYZ', quoteCoin: 'USDT', symbolStatus: 'maintain', symbolType: 'perpetual', pricePlace: '2', priceEndStep: '1', sizeMultiplier: '0.01' },
    ],
  });
  assert.equal(out.instruments.length, 1);
  assert.equal(out.instruments[0].tickSize, 0.01);
  assert.equal(out.instruments[0].qtyStep, 0.01);
  assert.equal(out.instruments[0].maxLeverage, 125);
  assert.equal(normalizeBitgetInstruments({ code: '40001', data: [] }), null);
});

test('positions expose the attached stop-loss and take-profit', () => {
  const bitget = normalizeBitgetPositions({ code: '00000', data: [{ symbol: 'BTCUSDT', holdSide: 'short', total: '0.02', openPriceAvg: '60000', markPrice: '59900', stopLoss: '', takeProfit: '59500', unrealizedPL: '2', leverage: '20' }] });
  assert.equal(bitget[0].side, 'SHORT');
  assert.equal(bitget[0].stopLoss, null);
  assert.equal(bitget[0].takeProfit, 59500);
});

test('ledger sync rejects malformed client reports', () => {
  const good = { clientOrderId: 'abc12345-xyz', exchange: 'Bitget', symbol: 'SOLUSDT', side: 'LONG', capitalUsd: 5, leverage: 10, tpPercent: 0.4, slPercent: 0.2, route: 'direct' };
  assert.equal(sanitizeSyncedOrder(good).exchange, 'bitget');
  assert.equal(sanitizeSyncedOrder({ ...good, exchange: 'kraken' }), null);
  assert.equal(sanitizeSyncedOrder({ ...good, side: 'UP' }), null);
  assert.equal(sanitizeSyncedOrder({ ...good, clientOrderId: 'x' }), null);
  assert.equal(sanitizeSyncedOrder({ ...good, capitalUsd: -1 }), null);
  assert.equal(sanitizeSyncedOrder(null), null);
});
