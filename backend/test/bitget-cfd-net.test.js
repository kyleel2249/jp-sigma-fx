import test from 'node:test';
import assert from 'node:assert/strict';
import { netProfitView, minNetTakeProfitPercent, listCfdPositionsWithNet, summariseCfdPositions, CFD_MIN_NET_TP_PCT } from '../functions/_lib/bitget-cfd-net.js';
import { normaliseCfdPosition } from '../functions/_lib/bitget-cfd-positions.js';

const env = { BITGET_BASE_URL: 'https://api.bitget.com', BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
const instrument = { symbol: 'EURUSD.s', contractSize: 100000, exchangeRate: 1 };
const longRow = { positionId: '1', symbol: 'EURUSD.s', side: 'buy', qty: '0.1', openPrice: '1.08', takeProfit: '1.0836', stopLoss: '', interest: '0', unrealizedPnl: '15', totalProfit: '15' };

test('net = Bitget gross minus estimated round-trip costs', () => {
  const v = netProfitView(normaliseCfdPosition(longRow), instrument);
  assert.ok(Math.abs(v.notionalUsd - 10800) < 1e-6);
  assert.ok(Math.abs(v.costsUsd - 21.6) < 1e-6);
  assert.ok(Math.abs(v.netUsd - (15 - 21.6)) < 1e-6);
  assert.equal(v.lossSideStop, false);
});

test('the net result at the take-profit is after costs and says whether it is a profit', () => {
  const v = netProfitView(normaliseCfdPosition(longRow), instrument);
  assert.ok(Math.abs(v.netAtTakeProfitUsd - (36 - 21.6)) < 1e-6);
  assert.equal(v.takeProfitInNetProfit, true);
  const tooClose = netProfitView(normaliseCfdPosition({ ...longRow, takeProfit: '1.0805' }), instrument);
  assert.equal(tooClose.takeProfitInNetProfit, false, 'a take-profit inside the cost band would close at a net loss');
});

test('a short is valued in the opposite direction', () => {
  const short = netProfitView(normaliseCfdPosition({ ...longRow, side: 'sell', takeProfit: '1.0764', unrealizedPnl: '-5' }), instrument);
  assert.ok(Math.abs(short.netAtTakeProfitUsd - (36 - 21.6)) < 1e-6);
  assert.ok(Math.abs(short.netUsd - (-5 - 21.6)) < 1e-6);
});

test('accrued interest is counted as a cost and a stop on the position is flagged', () => {
  const v = netProfitView(normaliseCfdPosition({ ...longRow, interest: '-0.4', stopLoss: '1.07' }), instrument);
  assert.ok(Math.abs(v.costsUsd - 22.0) < 1e-6);
  assert.equal(v.lossSideStop, true);
});

test('without contract data nothing is guessed', () => {
  const v = netProfitView(normaliseCfdPosition(longRow), undefined);
  assert.equal(v.netUsd, null);
  assert.equal(v.costsUsd, null);
  assert.equal(v.takeProfitInNetProfit, null);
  assert.equal(v.grossUsd, 15);
});

test('the minimum take-profit can be raised by configuration but never lowered', () => {
  assert.equal(minNetTakeProfitPercent({}), CFD_MIN_NET_TP_PCT);
  assert.equal(minNetTakeProfitPercent({ FX_CFD_MIN_NET_TP_PCT: '0.05' }), CFD_MIN_NET_TP_PCT);
  assert.equal(minNetTakeProfitPercent({ FX_CFD_MIN_NET_TP_PCT: '0.5' }), 0.5);
  assert.equal(minNetTakeProfitPercent({ FX_CFD_MIN_NET_TP_PCT: 'x' }), CFD_MIN_NET_TP_PCT);
});

test('the summary totals the known nets and counts what needs attention, never treating unknown as zero', () => {
  const a = netProfitView(normaliseCfdPosition(longRow), instrument);
  const b = netProfitView(normaliseCfdPosition({ ...longRow, positionId: '2', takeProfit: '', stopLoss: '1.07', unrealizedPnl: '30' }), instrument);
  const c = netProfitView(normaliseCfdPosition({ ...longRow, positionId: '3', takeProfit: '1.0805' }), instrument);
  const unknown = netProfitView(normaliseCfdPosition({ ...longRow, positionId: '4' }), undefined);
  const s = summariseCfdPositions([a, b, c, unknown]);
  assert.equal(s.count, 4);
  assert.ok(Math.abs(s.netUsd - ((15 - 21.6) + (30 - 21.6) + (15 - 21.6))) < 1e-6);
  assert.equal(s.netUnknown, 1);
  assert.equal(s.withLossSideStop, 1);
  assert.equal(s.withoutTakeProfit, 1);
  assert.equal(s.takeProfitNotInNetProfit, 1);
  assert.equal(summariseCfdPositions([]).netUsd, null);
  assert.equal(summariseCfdPositions([unknown]).netUsd, null);
});

test('the listing joins positions to the catalogue and survives a catalogue failure', async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/current-positions')) return new Response(JSON.stringify({ code: '00000', data: [longRow] }), { status: 200 });
    if (path.endsWith('/account/instruments')) return new Response(JSON.stringify({ code: '00000', data: [{ symbol: 'EURUSD.s', symbolCategory: 'EURUSD', contractSize: '100000', exchangeRate: '1' }] }), { status: 200 });
    return new Response('{}', { status: 404 });
  };
  const ok = await listCfdPositionsWithNet(env, { fetchImpl });
  assert.equal(ok.ok, true);
  assert.ok(Math.abs(ok.positions[0].netUsd - (-6.6)) < 1e-6);
  assert.equal(ok.summary.count, 1);
  const noCatalogue = await listCfdPositionsWithNet(env, { fetchImpl: async (url) => new URL(url).pathname.endsWith('/current-positions')
    ? new Response(JSON.stringify({ code: '00000', data: [longRow] }), { status: 200 }) : new Response('{}', { status: 500 }) });
  assert.equal(noCatalogue.ok, true);
  assert.equal(noCatalogue.instrumentsAvailable, false);
  assert.equal(noCatalogue.positions[0].netUsd, null);
  assert.equal(noCatalogue.summary.netUnknown, 1);
});
