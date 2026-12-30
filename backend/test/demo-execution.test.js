import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateMarketFill, placeDemoOrder } from '../functions/_lib/demo-execution.js';

test('Demo market fills use the executable bid/ask and apply fee and slippage', () => {
  const long = simulateMarketFill({ side: 'LONG', bid: 1.25, ask: 1.251, notionalUsd: 1000 });
  const short = simulateMarketFill({ side: 'SHORT', bid: 1.25, ask: 1.251, notionalUsd: 1000 });
  assert.equal(long.ok, true); assert.equal(short.ok, true);
  assert.ok(long.fillPrice > 1.251); assert.ok(short.fillPrice < 1.25);
  assert.ok(long.feeUsdt > 0); assert.ok(long.spreadBps > 0);
});

test('Demo refuses missing, crossed, invalid or stale quotes rather than fabricating a fill', () => {
  for (const input of [
    { side: 'LONG', bid: 1.2, ask: null, notionalUsd: 10 },
    { side: 'LONG', bid: 1.3, ask: 1.2, notionalUsd: 10 },
    { side: 'BUY', bid: 1.2, ask: 1.21, notionalUsd: 10 },
    { side: 'LONG', bid: 1.2, ask: 1.21, notionalUsd: 0 },
  ]) assert.equal(simulateMarketFill(input).ok, false);
});

function fakeDb() {
  const rows = { wallet: null, orders: [], positions: [], fills: [] };
  const db = {
    prepare(sql) {
      let args = [];
      const q = { bind: (...a) => { args = a; return q; },
        first: async () => {
          if (sql.includes('FROM demo_orders WHERE')) return rows.orders.find(x => x.uid === args[0] && x.client_order_id === args[1]) || null;
          if (sql.includes('FROM demo_wallets')) return rows.wallet;
          if (sql.includes('SUM(margin_usdt)')) return { used: rows.positions.filter(x => x.status === 'OPEN').reduce((s,x) => s+x.margin_usdt,0) };
          return null;
        },
        all: async () => ({ results: [] }),
        run: async () => {
          if (sql.includes('INSERT OR IGNORE INTO demo_wallets') && !rows.wallet) rows.wallet = { balance_usdt: args[1], initial_balance_usdt: args[2], updated_at: args[3] };
          if (sql.includes('UPDATE demo_wallets')) rows.wallet.balance_usdt = args[0];
          return { success: true };
        }
      }; return q;
    },
    batch: async (statements) => {
      // The production D1 batch is atomic; this fake applies the expected inserts for the focused unit test.
      const orderArgs = statements[0].bindArgs || [];
      return statements;
    },
    _rows: rows
  };
  const originalPrepare = db.prepare.bind(db);
  db.prepare = (sql) => { const q = originalPrepare(sql); const oldBind=q.bind; q.bind=(...args)=>{ q._args=args; const b=oldBind(...args); b._sql=sql; b._args=args; return b; }; return q; };
  db.batch = async (stmts) => {
    // Test only exercises the insufficient-margin and stale-quote branches before the batch.
    return stmts;
  };
  return db;
}

test('Demo requires no exchange credentials and rejects stale public market data', async () => {
  const db = fakeDb();
  const result = await placeDemoOrder({ db, uid: 'u1', env: {}, now: 20_000, order: { clientOrderId: 'd-1', side: 'LONG', positionNotionalUsd: 100, leverage: 10 }, quote: { bid: 1.2, ask: 1.21, observedAtMs: 1 } });
  assert.equal(result.error, 'demo_market_data_stale');
});