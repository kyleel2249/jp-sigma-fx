import test from 'node:test';
import assert from 'node:assert/strict';
import { demoExecutionConfig, executeDemoOrder, markDemoPositions } from '../functions/_lib/demo-execution.js';

function fakeDb({ insertChanges = 1, rows = [] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              calls.push({sql,args});
              return {meta:{changes:insertChanges,last_row_id:42}};
            },
            async first() { return null; },
            async all() { return {results:rows}; },
          };
        },
      };
    },
  };
}

const order = {
  clientOrderId:'demo-order-0001', symbol:'SOLUSDT', exchange:'bitget', side:'LONG',
  capitalUsd:10, leverage:2, positionNotionalUsd:20, slPercent:1, tpPercent:2,
};

test('Demo simulator models spread, slippage, fees and protective levels without private exchange access', async () => {
  const db = fakeDb();
  const env = {LEDGER_DB:db, DEMO_SPREAD_BPS:'4', DEMO_SLIPPAGE_BPS:'2', DEMO_TAKER_FEE_BPS:'6'};
  const result = await executeDemoOrder(env,order,100,{uid:'user-1',source:'unit-test'});
  assert.equal(result.ok,true);
  assert.equal(result.mode,'demo');
  assert.equal(result.status,'open');
  assert.equal(result.fillRatio,1);
  assert.ok(result.entryPrice > 100, 'long entry receives adverse spread/slippage');
  assert.ok(result.stopLossPrice < result.entryPrice);
  assert.ok(result.takeProfitPrice > result.entryPrice);
  assert.ok(result.entryFeeUsd > 0);
  assert.ok(result.estimatedSlippageUsd > 0);
  assert.equal(db.calls.length,1);
  assert.match(db.calls[0].sql,/INSERT OR IGNORE INTO demo_orders/);
  assert.equal(db.calls[0].args[1],'user-1');
});

test('Demo idempotency returns the existing order rather than creating a second fill', async () => {
  const db = fakeDb({insertChanges:0});
  db.prepare = (sql) => ({bind:()=>({
    async run(){return {meta:{changes:0}}},
    async first(){return {id:7,status:'open',entry_price:100.1,stop_loss:99,take_profit:102}},
    async all(){return {results:[]}}
  })});
  const result = await executeDemoOrder({LEDGER_DB:db},order,100,{uid:'user-1'});
  assert.equal(result.ok,true);
  assert.equal(result.duplicate,true);
  assert.equal(result.orderId,7);
});

test('Demo position guardian closes positions at SL/TP and records net P&L after costs', async () => {
  const db = fakeDb({rows:[{
    id:3,side:'LONG',entry_price:100,stop_loss:99,take_profit:102,quantity:1,
    notional_usd:100,entry_fee_usd:0.06,created_at:Date.now()-3600000,
  }]});
  const result = await markDemoPositions({LEDGER_DB:db,DEMO_TAKER_FEE_BPS:'6'},'SOLUSDT',102);
  assert.equal(result.ok,true);
  assert.equal(result.marked,1);
  assert.equal(result.closed,1);
  assert.match(db.calls[0].sql,/status='closed'/);
  assert.equal(db.calls[0].args[2],'take_profit');
  assert.ok(db.calls[0].args[6] > 0);
});

test('Demo cost assumptions have stable conservative defaults', () => {
  assert.deepEqual(demoExecutionConfig({}),{spreadBps:2,slippageBps:1,takerFeeBps:6,fundingBpsPer8h:1});
});

test('Bitget CFD Demo sizing preserves exchange lots and forces contract-aware SL/TP', async () => {
  const db=fakeDb();
  const cfdOrder={clientOrderId:'cfd-demo-order-0001',symbol:'EURUSD.s',exchange:'bitget-cfd',side:'LONG',
    capitalUsd:100,leverage:50,positionNotionalUsd:11000,qty:'0.10',slPercent:0.2,tpPercent:0.6,
    stopLossPrice:'1.07786',takeProfitPrice:'1.08650'};
  const result=await executeDemoOrder({LEDGER_DB:db,STOP_LOSS_ENABLED:'false'},cfdOrder,1.08002,{
    uid:'user-1',source:'forex-cfd-agent',forceStopLoss:true,contractSize:100000,profitCurrencyConversion:1
  });
  assert.equal(result.ok,true);
  assert.equal(result.quantity,0.1);
  assert.equal(result.stopLossPrice,1.07786);
  assert.equal(result.takeProfitPrice,1.0865);
  assert.equal(db.calls[0].args[6],'bitget-cfd');
  assert.equal(db.calls[0].args[8],0.1);
  assert.equal(db.calls[0].args[9],11000);
  const metadata=JSON.parse(db.calls[0].args[17]);
  assert.equal(metadata.forceStopLoss,true);
  assert.equal(metadata.contractSize,100000);
});

test('Bitget CFD Demo stop guardian uses the persisted mandatory stop even when the global legacy switch is off', async () => {
  const db=fakeDb({rows:[{
    id:9,side:'LONG',entry_price:1.08,stop_loss:1.078,take_profit:1.086,quantity:0.1,
    notional_usd:10800,entry_fee_usd:0.6,created_at:Date.now()-60000,
    metadata_json:JSON.stringify({forceStopLoss:true,contractSize:100000,profitCurrencyConversion:1})
  }]});
  const result=await markDemoPositions({LEDGER_DB:db,STOP_LOSS_ENABLED:'false'},'EURUSD.s',1.077);
  assert.equal(result.closed,1);
  assert.equal(db.calls[0].args[2],'stop_loss');
  assert.ok(db.calls[0].args[3]<0);
});
