import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBitgetInstruments, normalizeBybitInstruments } from '../functions/_lib/instruments.js';
import { normalizeBitgetPositions, normalizeBybitPositions } from '../functions/_lib/positions.js';
import { sanitizeSyncedOrder } from '../functions/api/ledger/sync.js';

test('bybit instruments keep only trading USDT linear perpetuals', () => {
  const out = normalizeBybitInstruments({
    retCode: 0,
    result: {
      nextPageCursor: 'abc',
      list: [
        { symbol: 'BTCUSDT', status: 'Trading', contractType: 'LinearPerpetual', quoteCoin: 'USDT', baseCoin: 'BTC', priceFilter: { tickSize: '0.10' }, lotSizeFilter: { qtyStep: '0.001', minOrderQty: '0.001', maxMktOrderQty: '100', minNotionalValue: '5' }, leverageFilter: { maxLeverage: '100.00' } },
        { symbol: 'BTC-26DEC25', status: 'Trading', contractType: 'LinearFutures', quoteCoin: 'USDT', baseCoin: 'BTC', priceFilter: { tickSize: '0.1' }, lotSizeFilter: { qtyStep: '0.001' } },
        { symbol: 'ETHPERP', status: 'Trading', contractType: 'LinearPerpetual', quoteCoin: 'USDC', baseCoin: 'ETH', priceFilter: { tickSize: '0.1' }, lotSizeFilter: { qtyStep: '0.01' } },
        { symbol: 'OLDUSDT', status: 'Closed', contractType: 'LinearPerpetual', quoteCoin: 'USDT', baseCoin: 'OLD', priceFilter: { tickSize: '0.1' }, lotSizeFilter: { qtyStep: '0.01' } },
      ],
    },
  });
  assert.equal(out.instruments.length, 1);
  assert.equal(out.instruments[0].symbol, 'BTCUSDT');
  assert.equal(out.instruments[0].tickSize, 0.1);
  assert.equal(out.instruments[0].maxLeverage, 100);
  assert.equal(out.nextCursor, 'abc');
  assert.equal(normalizeBybitInstruments({ retCode: 10001 }), null);
});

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
  const bybit = normalizeBybitPositions({ retCode: 0, result: { list: [
    { symbol: 'BTCUSDT', side: 'Buy', size: '0.01', avgPrice: '60000', markPrice: '60100', stopLoss: '59800', takeProfit: '60300', unrealisedPnl: '1', leverage: '20', positionValue: '601' },
    { symbol: 'ETHUSDT', side: '', size: '0' },
  ] } });
  assert.equal(bybit.length, 1);
  assert.equal(bybit[0].side, 'LONG');
  assert.equal(bybit[0].stopLoss, 59800);
  const unprotected = normalizeBybitPositions({ retCode: 0, result: { list: [{ symbol: 'SOLUSDT', side: 'Sell', size: '2', avgPrice: '100', markPrice: '99', stopLoss: '0', takeProfit: '' }] } });
  assert.equal(unprotected[0].stopLoss, null);
  assert.equal(unprotected[0].takeProfit, null);
  const bitget = normalizeBitgetPositions({ code: '00000', data: [{ symbol: 'BTCUSDT', holdSide: 'short', total: '0.02', openPriceAvg: '60000', markPrice: '59900', stopLoss: '', takeProfit: '59500', unrealizedPL: '2', leverage: '20' }] });
  assert.equal(bitget[0].side, 'SHORT');
  assert.equal(bitget[0].stopLoss, null);
  assert.equal(bitget[0].takeProfit, 59500);
});

test('ledger sync rejects malformed client reports', () => {
  const good = { clientOrderId: 'abc12345-xyz', exchange: 'Bybit', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 5, leverage: 10, tpPercent: 0.4, slPercent: 0.2, route: 'direct' };
  assert.equal(sanitizeSyncedOrder(good).exchange, 'bybit');
  assert.equal(sanitizeSyncedOrder({ ...good, side: 'UP' }), null);
  assert.equal(sanitizeSyncedOrder({ ...good, clientOrderId: 'x' }), null);
  assert.equal(sanitizeSyncedOrder({ ...good, capitalUsd: -1 }), null);
  assert.equal(sanitizeSyncedOrder(null), null);
});
