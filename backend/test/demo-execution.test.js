import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { simulateMarketFill, placeDemoOrder, closeDemoPosition, demoSnapshot } from '../functions/_lib/demo-execution.js';

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0028_demo_execution_ledger.sql', import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values),
    run: async () => { const result = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(result.changes || 0) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
  });
  return { prepare: (sql) => statement(sql), batch: async (statements) => {
    db.exec('BEGIN'); try { for (const s of statements) db.prepare(s.sql).run(...s.args); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }, raw: db };
}

test('Demo market fills use executable bid/ask and apply fees and slippage', () => {
  const long = simulateMarketFill({ side: 'LONG', bid: 1.25, ask: 1.251, notionalUsd: 1000 });
  const short = simulateMarketFill({ side: 'SHORT', bid: 1.25, ask: 1.251, notionalUsd: 1000 });
  assert.equal(long.ok, true); assert.equal(short.ok, true);
  assert.ok(long.fillPrice > 1.251); assert.ok(short.fillPrice < 1.25);
  assert.ok(long.feeUsdt > 0); assert.ok(long.spreadBps > 0);
});

test('Demo rejects missing, crossed, invalid quotes rather than inventing a fill', () => {
  for (const input of [
    { side: 'LONG', bid: 1.2, ask: null, notionalUsd: 10 },
    { side: 'LONG', bid: 1.3, ask: 1.2, notionalUsd: 10 },
    { side: 'BUY', bid: 1.2, ask: 1.21, notionalUsd: 10 },
    { side: 'LONG', bid: 1.2, ask: 1.21, notionalUsd: 0 },
  ]) assert.equal(simulateMarketFill(input).ok, false);
});

test('Demo opens a durable virtual position without Bitget credentials and is idempotent', async () => {
  const db = fakeD1();
  const order = { clientOrderId: 'demo-order-001', symbol: 'GBPUSDUSDT', side: 'LONG', positionNotionalUsd: 1000, leverage: 10, tpPercent: 0.5, strategyId: 'FOREX:MTF_BREAK_RETEST', agentId: 'day_atlas', botId: 'atlas' };
  const quote = { bid: 1.25, ask: 1.251, observedAtMs: 10_000 };
  const first = await placeDemoOrder({ db, uid: 'operator', order, quote, env: {}, now: 11_000 });
  assert.equal(first.ok, true); assert.equal(first.mode, 'demo'); assert.equal(first.simulated, true);
  assert.ok(first.entryPrice > quote.ask);
  const second = await placeDemoOrder({ db, uid: 'operator', order, quote, env: {}, now: 12_000 });
  assert.equal(second.duplicate, true);
  const state = await demoSnapshot({ db, uid: 'operator', now: 12_000 });
  assert.equal(state.positions.length, 1); assert.equal(state.orders.length, 1); assert.equal(state.fills.length, 1);
  assert.equal(state.fills[0].simulated, 1);
});

test('Demo refuses stale quotes and insufficient virtual margin', async () => {
  const db = fakeD1();
  const order = { clientOrderId: 'demo-order-002', symbol: 'GBPUSDUSDT', side: 'LONG', positionNotionalUsd: 100_000, leverage: 1, tpPercent: 0.5 };
  const stale = await placeDemoOrder({ db, uid: 'operator', order, quote: { bid: 1.2, ask: 1.21, observedAtMs: 1 }, env: {}, now: 20_000 });
  assert.equal(stale.error, 'demo_market_data_stale');
  const insufficient = await placeDemoOrder({ db, uid: 'operator', order, quote: { bid: 1.2, ask: 1.21, observedAtMs: 20_000 }, env: { DEMO_INITIAL_BALANCE_USDT: '100' }, now: 20_100 });
  assert.equal(insufficient.error, 'demo_insufficient_virtual_margin');
});
test('Demo close releases reserved margin without inflating wallet balance and records realised PnL', async () => {
  const db = fakeD1();
  const order = { clientOrderId: 'demo-order-close', symbol: 'GBPUSDUSDT', side: 'LONG', positionNotionalUsd: 1000, leverage: 10, tpPercent: 0.5 };
  const opened = await placeDemoOrder({ db, uid: 'operator', order, quote: { bid: 1.25, ask: 1.251, observedAtMs: 10_000 }, env: {}, now: 10_100 });
  assert.equal(opened.ok, true);
  const closed = await closeDemoPosition({ db, uid: 'operator', positionId: opened.positionId, quote: { bid: 1.26, ask: 1.261, observedAtMs: 11_000 }, env: {}, now: 11_100 });
  assert.equal(closed.ok, true);
  assert.ok(closed.netPnlUsdt > 0);
  const wallet = db.raw.prepare('SELECT balance_usdt FROM demo_wallets WHERE uid = ?').get('operator');
  const expected = 10_000 - opened.feeUsdt + closed.grossPnlUsdt - closed.closeFeeUsdt;
  assert.ok(Math.abs(wallet.balance_usdt - expected) < 0.000001);
  const state = await demoSnapshot({ db, uid: 'operator', now: 11_100 });
  assert.equal(state.positions.length, 0); assert.equal(state.trades.length, 1);
});