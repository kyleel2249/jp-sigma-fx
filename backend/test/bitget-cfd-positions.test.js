import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseCfdPosition, listCfdPositions, validateCfdClose, closeCfdPosition } from '../functions/_lib/bitget-cfd-positions.js';

const env = { BITGET_BASE_URL: 'https://api.bitget.com', BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
const row = { positionId: '9001', symbol: 'EURUSD.s', side: 'buy', qty: '0.10', openPrice: '1.08000', takeProfit: '1.08600', stopLoss: '', interest: '0', unrealizedPnl: '1.5', totalProfit: '2.5' };

function exchange(initial, { closeStatus = 200, closeBody = { code: '00000', data: {} }, keepOpen = false } = {}) {
  const state = { positions: initial, calls: [] };
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname, method = init.method || 'GET';
    state.calls.push({ path, method, body: init.body });
    if (path.endsWith('/current-positions')) return new Response(JSON.stringify({ code: '00000', data: state.positions }), { status: 200 });
    if (path.endsWith('/close-positions')) {
      if (closeStatus === 200 && !keepOpen) state.positions = [];
      return new Response(JSON.stringify(closeBody), { status: closeStatus });
    }
    return new Response('{}', { status: 404 });
  };
  return { state, fetchImpl };
}

test('a position row is normalised, and unreadable rows are rejected', () => {
  const p = normaliseCfdPosition(row);
  assert.equal(p.side, 'LONG');
  assert.equal(p.symbol, 'EURUSD.s');
  assert.equal(p.symbolCategory, 'EURUSD');
  assert.equal(p.qty, 0.1);
  assert.equal(p.stopLoss, null, 'an empty stop is no stop');
  assert.equal(p.takeProfit, 1.086);
  assert.equal(normaliseCfdPosition({ ...row, side: 'sell' }).side, 'SHORT');
  assert.equal(normaliseCfdPosition({ ...row, qty: '0' }), null);
  assert.equal(normaliseCfdPosition({ ...row, positionId: '' }), null);
  assert.equal(normaliseCfdPosition({ ...row, side: 'flat' }), null);
});

test('listing reports unreadable rows instead of hiding them', async () => {
  const { fetchImpl } = exchange([row, { symbol: 'GBPUSD.s' }]);
  const result = await listCfdPositions(env, { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.positions.length, 1);
  assert.equal(result.unreadable, 1);
});

test('close request validation', () => {
  assert.deepEqual(validateCfdClose({ symbol: 'EURUSD.s', positionId: '9001' }), { symbol: 'EURUSD.s', positionId: '9001', qty: null });
  assert.equal(validateCfdClose({ symbol: 'EURUSD', positionId: '9001', qty: '0.05' }).qty, '0.05');
  assert.equal(validateCfdClose({ symbol: 'EURUSD', positionId: '9001', qty: '-1' }), null);
  assert.equal(validateCfdClose({ symbol: 'EURUSD', positionId: '9001', qty: '0' }), null);
  assert.equal(validateCfdClose({ symbol: 'EUR/USD', positionId: '9001' }), null);
  assert.equal(validateCfdClose({ symbol: 'EURUSD', positionId: '../x' }), null);
});

test('a full close sends the exact position id and quantity once, then reconciles', async () => {
  const { state, fetchImpl } = exchange([row]);
  const result = await closeCfdPosition(env, { symbol: 'EURUSD.s', positionId: '9001', qty: null }, { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.fullyClosed, true);
  assert.equal(result.remainingQty, 0);
  const closes = state.calls.filter((c) => c.path.endsWith('/close-positions'));
  assert.equal(closes.length, 1);
  assert.equal(closes[0].method, 'POST');
  assert.deepEqual(JSON.parse(closes[0].body), { positionId: '9001', qty: '0.10' });
});

test('a close of a position the account does not hold sends nothing', async () => {
  const { state, fetchImpl } = exchange([row]);
  const wrongId = await closeCfdPosition(env, { symbol: 'EURUSD.s', positionId: '1', qty: null }, { fetchImpl });
  assert.equal(wrongId.error, 'cfd_position_not_found');
  const wrongSymbol = await closeCfdPosition(env, { symbol: 'GBPUSD.s', positionId: '9001', qty: null }, { fetchImpl });
  assert.equal(wrongSymbol.error, 'cfd_position_not_found');
  assert.equal(state.calls.filter((c) => c.path.endsWith('/close-positions')).length, 0);
});

test('a close larger than the position is refused before anything is sent', async () => {
  const { state, fetchImpl } = exchange([row]);
  const result = await closeCfdPosition(env, { symbol: 'EURUSD.s', positionId: '9001', qty: '0.50' }, { fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'close_qty_exceeds_position');
  assert.equal(state.calls.filter((c) => c.path.endsWith('/close-positions')).length, 0);
});

test('a partial close reports what remains', async () => {
  const { state, fetchImpl } = exchange([row], { keepOpen: true });
  const result = await closeCfdPosition(env, { symbol: 'EURUSD.s', positionId: '9001', qty: '0.04' }, { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.fullyClosed, false);
  assert.equal(result.remainingQty, 0.1, 'the mock keeps the position; the route reports exactly what Bitget returns');
  assert.equal(JSON.parse(state.calls.find((c) => c.path.endsWith('/close-positions')).body).qty, '0.04');
});

test('an upstream 5xx on the close is ambiguous and never retried', async () => {
  const { state, fetchImpl } = exchange([row], { closeStatus: 503, closeBody: { code: '500' } });
  const result = await closeCfdPosition(env, { symbol: 'EURUSD.s', positionId: '9001', qty: null }, { fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.ambiguous, true);
  assert.equal(state.calls.filter((c) => c.path.endsWith('/close-positions')).length, 1);
});
