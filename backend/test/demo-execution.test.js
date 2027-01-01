import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { simulateMarketFill, placeDemoOrder, closeDemoPosition, demoSnapshot, adjustDemoWallet, closeAllDemoPositions, setDemoHistory, describeOpenPositions } from '../functions/_lib/demo-execution.js';

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0028_demo_execution_ledger.sql', '0029_demo_wallet_events.sql', '0030_demo_history_marks.sql']) db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values),
    run: async () => { const result = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(result.changes || 0) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
  });
  return { prepare: (sql) => statement(sql), batch: async (statements) => {
    db.exec('BEGIN'); try { const out = statements.map((s) => ({ meta: { changes: Number(db.prepare(s.sql).run(...s.args).changes) } })); db.exec('COMMIT'); return out; }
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
const ORDER = { clientOrderId: 'demo-wallet-1', symbol: 'GBPUSDUSDT', side: 'LONG', positionNotionalUsd: 1000, leverage: 10, tpPercent: 0.5 };
const openOne = (db) => placeDemoOrder({ db, uid: 'operator', order: ORDER, quote: { bid: 1.25, ask: 1.251, observedAtMs: 10_000 }, now: 10_100 });
const marks = (bid, ask, at = 20_000) => new Map([['GBPUSDUSDT', { bid, ask, observedAtMs: at }]]);
const adjust = (db, action, amountUsdt, extra = {}) => adjustDemoWallet({ db, uid: 'operator', action, amountUsdt, now: 20_000, ...extra });

test('Demo wallet can be set before any order, and reset restores the chosen starting amount', async () => {
  const db = fakeD1();
  assert.equal((await adjust(db, 'set_balance', '2500.50')).balanceUsdt, 2500.5);
  assert.equal((await demoSnapshot({ db, uid: 'operator', now: 20_000 })).account.equityUsdt, 2500.5);
  assert.equal((await adjust(db, 'reset', 500)).balanceUsdt, 500);
  await adjust(db, 'set_balance', 900, { now: 20_001 });
  const restored = await adjust(db, 'reset', undefined, { now: 20_002 });
  assert.equal(restored.balanceUsdt, 500);
  const state = await demoSnapshot({ db, uid: 'operator', now: 20_003 });
  assert.equal(state.walletEvents.length, 4);
  assert.equal(state.account.startingBalanceUsdt, 500);
});

test('Demo wallet rejects invalid amounts and unknown actions without changing the balance', async () => {
  const db = fakeD1();
  await adjust(db, 'set_balance', 100);
  for (const bad of [0, -5, '', 'abc', '1e9', true, null, undefined, NaN, Infinity, 2_000_000_000]) {
    assert.equal((await adjust(db, 'set_balance', bad)).error, 'demo_amount_invalid', String(bad));
  }
  assert.equal((await adjust(db, 'drain', 5)).error, 'demo_wallet_action_invalid');
  assert.equal(db.raw.prepare('SELECT balance_usdt FROM demo_wallets').get().balance_usdt, 100);
});

test('Demo equity edit accounts for unrealised P&L and needs fresh quotes', async () => {
  const db = fakeD1();
  assert.equal((await openOne(db)).ok, true);
  assert.equal((await adjust(db, 'set_equity', 5000)).error, 'demo_market_data_stale');
  assert.equal((await adjust(db, 'set_equity', 5000, { quotes: marks(1.26, 1.261, 1) })).error, 'demo_market_data_stale');
  const quotes = marks(1.26, 1.261);
  assert.equal((await adjust(db, 'set_equity', 5000, { quotes })).ok, true);
  const state = await demoSnapshot({ db, uid: 'operator', quotes, now: 20_000 });
  assert.ok(Math.abs(state.account.equityUsdt - 5000) < 1e-6);
  assert.ok(state.account.unrealisedPnlUsdt > 0);
  assert.equal(state.positions.length, 1);
});

test('Demo wallet cannot be set below the margin reserved by open positions', async () => {
  const db = fakeD1();
  await openOne(db);
  const low = await adjust(db, 'set_balance', 50);
  assert.equal(low.error, 'demo_amount_below_reserved_margin');
  assert.equal(low.reservedMarginUsdt, 100);
  assert.equal(low.minimumUsdt, 100);
});

test('Demo reset discards open positions, keeps history, and a late close cannot pay into the new wallet', async () => {
  const db = fakeD1();
  const opened = await openOne(db);
  const reset = await adjust(db, 'reset', 1000);
  assert.equal(reset.positionsDiscarded, 1);
  const late = await closeDemoPosition({ db, uid: 'operator', positionId: opened.positionId, quote: { bid: 1.3, ask: 1.301, observedAtMs: 20_000 }, now: 20_100 });
  assert.equal(late.error, 'demo_position_not_found_or_closed');
  const state = await demoSnapshot({ db, uid: 'operator', now: 20_200 });
  assert.equal(state.account.balanceUsdt, 1000);
  assert.equal(state.positions.length, 0);
  assert.equal(state.orders.length, 1);
  assert.equal(db.raw.prepare('SELECT status FROM demo_positions').get().status, 'RESET');
});

test('Demo close that loses a race with a reset is not credited', async () => {
  const db = fakeD1();
  const opened = await openOne(db);
  const realBatch = db.batch;
  db.batch = async (statements) => { db.batch = realBatch; await adjust(db, 'reset', 1000); return realBatch(statements); };
  const late = await closeDemoPosition({ db, uid: 'operator', positionId: opened.positionId, quote: { bid: 1.3, ask: 1.301, observedAtMs: 20_000 }, now: 20_100 });
  assert.equal(late.ok, false);
  assert.equal(db.raw.prepare('SELECT balance_usdt FROM demo_wallets').get().balance_usdt, 1000);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM demo_fills WHERE liquidity_type = 'SIMULATED_MARKET_CLOSE'").get().n, 0);
});

test('Demo close all closes every priced position and reports the ones without a quote', async () => {
  const db = fakeD1();
  await openOne(db);
  await placeDemoOrder({ db, uid: 'operator', order: { ...ORDER, clientOrderId: 'demo-wallet-2' }, quote: { bid: 1.25, ask: 1.251, observedAtMs: 10_000 }, now: 10_100 });
  await placeDemoOrder({ db, uid: 'operator', order: { ...ORDER, clientOrderId: 'demo-wallet-3', symbol: 'EURUSDUSDT' }, quote: { bid: 1.1, ask: 1.101, observedAtMs: 10_000 }, now: 10_100 });
  const positions = db.raw.prepare("SELECT position_id, symbol FROM demo_positions WHERE status = 'OPEN'").all();
  const result = await closeAllDemoPositions({ db, uid: 'operator', positions, quotes: marks(1.26, 1.261), now: 20_000 });
  assert.equal(result.closed.length, 2);
  assert.deepEqual(result.failed.map((f) => f.symbol), ['EURUSDUSDT']);
  assert.equal((await demoSnapshot({ db, uid: 'operator', now: 20_000 })).positions.length, 1);
});

test('Demo history reset hides past records, keeps open positions and the wallet, and can be restored', async () => {
  const db = fakeD1();
  const opened = await openOne(db);
  await closeDemoPosition({ db, uid: 'operator', positionId: opened.positionId, quote: { bid: 1.26, ask: 1.261, observedAtMs: 11_000 }, now: 11_100 });
  await placeDemoOrder({ db, uid: 'operator', order: { ...ORDER, clientOrderId: 'demo-still-open' }, quote: { bid: 1.25, ask: 1.251, observedAtMs: 12_000 }, now: 12_100 });
  const before = await demoSnapshot({ db, uid: 'operator', now: 13_000 });
  assert.equal((await setDemoHistory({ db, uid: 'operator', action: 'clear', now: 13_000 })).ok, true);
  const cleared = await demoSnapshot({ db, uid: 'operator', now: 13_001 });
  assert.deepEqual([cleared.trades.length, cleared.orders.length, cleared.fills.length], [0, 0, 0]);
  assert.equal(cleared.positions.length, 1);
  assert.equal(cleared.account.balanceUsdt, before.account.balanceUsdt);
  await setDemoHistory({ db, uid: 'operator', action: 'restore', now: 14_000 });
  const restored = await demoSnapshot({ db, uid: 'operator', now: 14_001 });
  assert.deepEqual([restored.trades.length, restored.orders.length, restored.fills.length], [1, 2, 3]);
  assert.equal((await setDemoHistory({ db, uid: 'operator', action: 'delete' })).error, 'demo_history_action_invalid');
});

test('open Demo positions are valued exactly as closing them would settle', async () => {
  const d1 = fakeD1();
  const now = Date.now();
  for (const [side, id] of [['LONG', 'val-long'], ['SHORT', 'val-short']]) {
    const order = { clientOrderId: id, symbol: 'GBPUSDUSDT', side, positionNotionalUsd: 1000, leverage: 10, tpPercent: 0.5 };
    await placeDemoOrder({ db: d1, uid: 'u', order, quote: { bid: 1.25, ask: 1.2502, observedAtMs: now }, now });
  }
  const quote = { bid: 1.256, ask: 1.2562, observedAtMs: now };
  const rows = d1.raw.prepare("SELECT * FROM demo_positions WHERE status = 'OPEN'").all();
  const described = describeOpenPositions(rows, new Map([['GBPUSDUSDT', quote]]), {}, now);
  for (const p of described) {
    assert.equal(p.leverage, 10);
    assert.ok(p.side === 'LONG' ? p.liquidation_price_est < p.entry_price : p.liquidation_price_est > p.entry_price);
    const even = { bid: p.breakeven_price, ask: p.breakeven_price, observedAtMs: now };
    const [atEven] = describeOpenPositions([p], new Map([['GBPUSDUSDT', even]]), {}, now);
    assert.ok(Math.abs(atEven.net_pnl_usdt) < 1e-4);
    const closed = await closeDemoPosition({ db: d1, uid: 'u', positionId: p.position_id, quote, now });
    assert.ok(Math.abs(closed.netPnlUsdt - p.net_pnl_usdt) < 1e-6);
  }
  const [stale] = describeOpenPositions(rows, new Map(), {}, now);
  assert.equal(stale.net_pnl_usdt, null);
});
