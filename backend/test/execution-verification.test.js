import './_fixed-clock.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers-d1.js';
import { onRequestPost as placeOrder } from '../functions/api/orders.js';
import { onRequestGet as orderStatus } from '../functions/api/orders/status.js';
import { onRequestGet as verificationGet, onRequestPost as verificationPost } from '../functions/api/verification.js';
import { advanceRun, loadRun, saveRun } from '../functions/_lib/execution-verification.js';

const ID = '3f2b1c9a-1111-4222-8333-944455556666';
const COMPACT = ID.replaceAll('-', '');
const body = {
  clientOrderId: ID, symbol: 'GBPUSDUSDT', exchange: 'bitget', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2,
  requestedMode: 'live', strategyId: 'FOREX:MTF_BREAK_RETEST', sessionEvidence: { h1CloseBreakout: true, m5Retest: true, m5Rejection: true },
};
const live = () => ({ TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: '*', STOP_LOSS_ENABLED: 'false',
  BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p', LEDGER_DB: makeD1() });
const reply = (data, code = '00000', status = 200, msg = 'success') => new Response(JSON.stringify({ code, msg, data }), { status });

/** A scripted Bitget. `state` is what the exchange currently holds. */
function exchange(state) {
  const seen = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    seen.push(url);
    const p = url.pathname;
    if (p.endsWith('/market/ticker')) return reply([{ symbol: 'GBPUSDUSDT', lastPr: '1.25' }]);
    if (p.endsWith('/market/contracts')) return reply([{ symbol: 'GBPUSDUSDT', symbolStatus: 'normal', maxLever: '100', sizeMultiplier: '1', volumePlace: '0', minTradeNum: '1', pricePlace: '4', priceEndStep: '1', minTradeUSDT: '5' }]);
    if (p.endsWith('/account/set-leverage')) return reply({});
    if (p.endsWith('/order/place-order')) return state.reject ? reply(null, '40762', 400, 'The order amount exceeds the balance') : reply({ orderId: 'ex-1', clientOid: JSON.parse(init.body).clientOid });
    if (p.endsWith('/order/detail')) {
      if (url.searchParams.get('clientOid') !== COMPACT || !state.order) return reply(null, '40109', 400, 'The data of the order cannot be found. Order does not exist');
      return reply({ orderId: 'ex-1', ...state.order });
    }
    if (p.endsWith('/position/all-position')) return reply(state.open ? [state.open] : []);
    if (p.endsWith('/position/history-position')) return reply({ list: state.history || [] });
    if (p.endsWith('/order/fills')) return reply({ fillList: state.fills || [] });
    throw new Error(`unexpected ${p}`);
  };
  return { fetchImpl, seen };
}

async function withFetch(fetchImpl, run) {
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try { return await run(); } finally { globalThis.fetch = original; }
}
const post = (env, payload, ip = '1.1.1.1') => placeOrder({ env, request: new Request('https://x/api/orders', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(payload) }) });
const statuses = (run) => Object.fromEntries(Object.entries(run.stages).map(([k, v]) => [k, v.status]));
const now = Date.now();
const filledOrder = { state: 'filled', baseVolume: '80', priceAvg: '1.2501', cTime: String(now) };

test('read-only verification probes GBPUSD and Gold market data and signed account reads', async () => {
  const env = live();
  const seen = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    seen.push(url);
    if (url.pathname.endsWith('/market/ticker')) return reply([{ symbol: url.searchParams.get('symbol'), lastPr: '2400' }]);
    if (url.pathname.endsWith('/market/candles')) return reply([{ ts: String(now), open: '2400', high: '2401', low: '2399', close: '2400', baseVol: '1' }]);
    if (url.pathname.endsWith('/position/all-position')) return reply([]);
    if (url.pathname.endsWith('/position/history-position')) return reply({ list: [] });
    if (url.pathname.endsWith('/order/fills')) return reply({ fillList: [] });
    throw new Error('unexpected ' + url.pathname);
  };
  await withFetch(fetchImpl, async () => {
    const response = await verificationPost({ env, request: new Request('https://x/api/verification', {
      method: 'POST', headers: { 'cf-connecting-ip': '10.0.0.20' }, body: JSON.stringify({ action: 'probe' }),
    }) });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.orderSent, false);
    assert.equal(result.readsPassed, true);
    for (const check of ['gold_market_ticker', 'gold_market_candles_1h', 'gold_market_candles_5m', 'gold_signed_position_history', 'gold_signed_fills'])
      assert.ok(result.checks.some((item) => item.check === check && item.status === 'PASSED'), check);
  });
  assert.ok(seen.some((url) => url.searchParams.get('symbol') === 'XAUUSDT'));
});

test('an acknowledged but unfilled order is not counted as executed', async () => {
  const env = live();
  await withFetch(exchange({ order: { state: 'live', baseVolume: '0' } }).fetchImpl, async () => {
    const j = await (await post(env, body, '10.0.0.1')).json();
    assert.equal(j.ok, true);
    assert.equal(j.executionConfirmed, false);
    const run = await loadRun(env, 'operator', ID);
    assert.equal(run.stages.ORDER_SUBMISSION.status, 'PASSED');
    assert.equal(run.stages.EXCHANGE_CONFIRMATION.status, 'PENDING');
    assert.match(run.stages.EXCHANGE_CONFIRMATION.reason, /state is live/);
    assert.equal(run.outcome, 'IN_PROGRESS');
  });
});

test('all eight stages pass only from Bitget responses, through closure and reconciliation', async () => {
  const env = live();
  const state = { order: filledOrder, open: { symbol: 'GBPUSDUSDT', holdSide: 'long', total: '80', openPriceAvg: '1.2501', takeProfit: '1.255' } };
  await withFetch(exchange(state).fetchImpl, async () => {
    const j = await (await post(env, body, '10.0.0.2')).json();
    assert.equal(j.executionConfirmed, true);
    let run = await loadRun(env, 'operator', ID);
    await saveRun(env, await advanceRun(run, env, 'https://api.bitget.com'));
    run = await loadRun(env, 'operator', ID);
    assert.equal(run.stages.POSITION_MANAGEMENT.status, 'PASSED');
    assert.equal(run.stages.TRADE_CLOSURE.status, 'PENDING');

    state.open = null;
    state.history = [{ symbol: 'GBPUSDUSDT', holdSide: 'long', ctime: String(now), utime: String(now + 1000), openTotalPos: '80', closeTotalPos: '80', pnl: '0.392', netProfit: '0.272', openAvgPrice: '1.2501', closeAvgPrice: '1.255' }];
    state.fills = [
      { symbol: 'GBPUSDUSDT', orderId: 'ex-1', side: 'buy', tradeSide: 'open', baseVolume: '80', profit: '0', feeDetail: [{ totalFee: '-0.06' }] },
      { symbol: 'GBPUSDUSDT', orderId: 'ex-2', side: 'sell', tradeSide: 'close', baseVolume: '80', profit: '0.392', feeDetail: [{ totalFee: '-0.06' }] },
    ];
    await saveRun(env, await advanceRun(run, env, 'https://api.bitget.com'));
    run = await loadRun(env, 'operator', ID);
    assert.deepEqual(Object.values(statuses(run)), Array(8).fill('PASSED'));
    assert.equal(run.outcome, 'VERIFIED');
    assert.equal(run.open, false);
    assert.equal(run.stages.RECONCILIATION.evidence.feesFromFills, 0.12);
    assert.ok(Object.values(run.stages).every((s) => s.at > 0));

    const report = await (await verificationGet({ env, request: new Request('https://x/api/verification') })).json();
    assert.equal(report.summary.pipelineProven, true);
    assert.equal(report.runs[0].stages.length, 8);
  });
});

test('a reconciliation mismatch is recorded as a failure with the reason', async () => {
  const env = live();
  const state = { order: filledOrder, history: [{ symbol: 'GBPUSDUSDT', holdSide: 'long', ctime: String(now - 3_600_000), utime: String(now + 1000), closeTotalPos: '80', pnl: '5' }], fills: [] };
  await withFetch(exchange(state).fetchImpl, async () => {
    await post(env, body, '10.0.0.3');
    const run = await advanceRun(await loadRun(env, 'operator', ID), env, 'https://api.bitget.com', { now: now + 3_600_000 });
    assert.equal(run.stages.RECONCILIATION.status, 'FAILED');
    assert.match(run.stages.RECONCILIATION.reason, /closing fills 0 != position closed 80/);
    assert.equal(run.stages.POSITION_MANAGEMENT.status, 'NOT_OBSERVED');
  });
});

test('a Bitget rejection stops the run with the exchange reason', async () => {
  const env = live();
  await withFetch(exchange({ reject: true }).fetchImpl, async () => {
    const j = await (await post(env, body, '10.0.0.4')).json();
    assert.equal(j.ok, false);
    const run = await loadRun(env, 'operator', ID);
    assert.equal(run.stages.ORDER_SUBMISSION.status, 'FAILED');
    assert.match(run.stages.ORDER_SUBMISSION.reason, /40762.*exceeds the balance/);
    assert.equal(run.stages.EXCHANGE_CONFIRMATION.status, 'NOT_REACHED');
    assert.equal(run.outcome, 'FAILED');
  });
});

test('status lookup finds a UUID order under the compact id it was submitted with', async () => {
  const env = live();
  await withFetch(exchange({ order: filledOrder }).fetchImpl, async () => {
    const j = await (await orderStatus({ env, request: new Request(`https://x/api/orders/status?exchange=bitget&symbol=GBPUSDUSDT&clientOrderId=${ID}`) })).json();
    assert.equal(j.found, true);
    assert.equal(j.status, 'filled');
  });
});

test('an order stopped on the phone is recorded without claiming any exchange stage', async () => {
  const env = live();
  const call = (payload) => verificationPost({ env, request: new Request('https://x/api/verification', { method: 'POST', body: JSON.stringify(payload) }) });
  assert.equal((await (await call({ action: 'blocked', ...body, reason: 'Duplicate prevented' })).json()).recorded, true);
  const run = await loadRun(env, 'operator', ID);
  assert.equal(run.stages.ORDER_SUBMISSION.reason, 'not submitted: Duplicate prevented');
  assert.equal(run.stages.EXCHANGE_CONFIRMATION.status, 'NOT_REACHED');
  assert.equal((await (await call({ action: 'blocked', ...body, reason: 'again' })).json()).recorded, false);
});

test('a unified account signs with BITGET_SECRET_KEY and confirms a v3 fill', async () => {
  const env = { ...live(), BITGET_ACCOUNT_MODE: 'uta' };
  const paths = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    if (url.pathname === '/api/v2/mix/market/ticker') return reply([{ lastPr: '1.25' }]);
    if (url.pathname === '/api/v2/mix/market/contracts') return reply([{ symbol: 'GBPUSDUSDT', symbolStatus: 'normal', sizeMultiplier: '1', volumePlace: '0', pricePlace: '4' }]);
    if (url.pathname === '/api/v3/account/settings') return reply({ holdMode: 'one_way_mode' });
    if (url.pathname === '/api/v3/trade/order-info') return reply({ orderId: 'ex-9', orderStatus: 'filled', cumExecQty: '80', avgPrice: '1.25' });
    if (url.pathname === '/api/v3/trade/place-order') return reply({ orderId: 'ex-9' });
    if (url.pathname.startsWith('/api/v3/')) return reply({ list: [] });
    throw new Error(`unexpected ${url.pathname}`);
  };
  await withFetch(fetchImpl, async () => {
    const j = await (await post(env, body, '10.0.0.5')).json();
    assert.equal(j.ok, true, j.error);
    assert.equal(j.executionConfirmed, true);
  });
  assert.ok(paths.includes('/api/v3/trade/place-order'));
});
