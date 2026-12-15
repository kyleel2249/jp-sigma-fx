import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers-d1.js';
import { recordIntentOnce, recordOutcome } from '../functions/_lib/ledger.js';
import { findCfdLedgerRow, reconcileCfdOrder, unresolvedCfdOrder, NOT_FOUND_AFTER_MS } from '../functions/_lib/cfd-reconcile.js';

const T = 1_800_000_000_000;
const order = (id) => ({ clientOrderId: id, exchange: 'bitget-cfd', symbol: 'EURUSD.s', side: 'LONG', capitalUsd: 100, leverage: 10,
  tpPercent: 0.5, slPercent: 0.3, qty: '0.02' });
const history = (list) => async () => ({ ok: true, payload: { data: { list } } });

async function ambiguous(env, id, extra = {}) {
  await recordIntentOnce(env, 'u1', order(id), 'live', T);
  await recordOutcome(env, 'u1', id, { status: 'ambiguous', mode: 'live', ...extra }, T);
  return findCfdLedgerRow(env, 'u1', id);
}

test('a lost order found in history is recorded as accepted', async () => {
  const env = { LEDGER_DB: makeD1() };
  const row = await ambiguous(env, 'cfd-live-0001');
  const result = await reconcileCfdOrder(env, 'u1', row, { now: T + 1000, request: history([{ orderId: '77', symbol: 'EURUSD.s', side: 'buy', qty: '0.02' }]) });
  assert.deepEqual([result.state, result.exchangeOrderId], ['accepted', '77']);
  assert.equal((await findCfdLedgerRow(env, 'u1', 'cfd-live-0001')).status, 'accepted');
});

test('absence is only conclusive after the history has had time to catch up', async () => {
  const env = { LEDGER_DB: makeD1() };
  const row = await ambiguous(env, 'cfd-live-0002');
  assert.equal((await reconcileCfdOrder(env, 'u1', row, { now: T + 1000, request: history([]) })).state, 'ambiguous');
  assert.equal((await reconcileCfdOrder(env, 'u1', row, { now: T + NOT_FOUND_AFTER_MS + 1, request: history([]) })).state, 'rejected');
});

test('unreadable history, two possible matches or a received transaction id stay unresolved', async () => {
  const env = { LEDGER_DB: makeD1() };
  const later = T + NOT_FOUND_AFTER_MS + 1;
  const row = await ambiguous(env, 'cfd-live-0003');
  assert.equal((await reconcileCfdOrder(env, 'u1', row, { now: later, request: async () => ({ ok: false }) })).state, 'ambiguous');
  const two = [{ orderId: '1', side: 'buy', qty: '0.02' }, { orderId: '2', side: 'buy', qty: '0.02' }];
  assert.equal((await reconcileCfdOrder(env, 'u1', row, { now: later, request: history(two) })).state, 'ambiguous');
  const received = await ambiguous(env, 'cfd-live-0004', { exchangeRequestId: 'trx-9' });
  assert.equal((await reconcileCfdOrder(env, 'u1', received, { now: later, request: history([]) })).state, 'ambiguous');
});

test('a new order on the pair waits while an earlier one is unknown', async () => {
  const env = { LEDGER_DB: makeD1() };
  await ambiguous(env, 'cfd-live-0005');
  const blocked = await unresolvedCfdOrder(env, 'u1', 'EURUSD.s', 'cfd-live-0006', { now: T + 1000, request: history([]) });
  assert.equal(blocked.clientOrderId, 'cfd-live-0005');
  assert.equal(await unresolvedCfdOrder(env, 'u1', 'GBPUSD.s', 'cfd-live-0006', { now: T + 1000, request: history([]) }), null);
  assert.equal(await unresolvedCfdOrder(env, 'u1', 'EURUSD.s', 'cfd-live-0006', { now: T + NOT_FOUND_AFTER_MS + 1, request: history([]) }), null);
});
