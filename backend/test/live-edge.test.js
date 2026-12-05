import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as trailing } from '../functions/api/positions/trailing-stop.js';
import { closeBitgetPart, validatePartialClose } from '../functions/api/positions/partial-close.js';
import { tryMakerEntry, makerWaitMs } from '../functions/_lib/maker.js';
import { placeBitgetLiveOrder } from '../functions/api/orders.js';
import { guardStop, runGuard, validateSignal, onRequestPost as deptRun } from '../functions/api/strategy/dept-run.js';

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const env = { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
const positions = reply.bind(null, { code: '00000', data: [{ symbol: 'SOLUSDT', holdSide: 'long', total: '2', openPriceAvg: '100', markPrice: '101' }] });
const queue = (...items) => {
  const calls = [];
  const impl = async (url, init) => { calls.push({ url, body: init?.body }); return items.shift()(); };
  return { impl, calls };
};

test('the trailing-stop path the app calls exists', () => assert.equal(typeof trailing, 'function'));

test('partial close falls back to one-way reduce-only on a mode mismatch', async () => {
  const q = queue(positions, () => reply({ code: '40774' }, 400), () => reply({ code: '00000', data: { orderId: '7' } }));
  const order = validatePartialClose({ exchange: 'bitget', symbol: 'SOLUSDT', side: 'LONG', size: '1', clientOrderId: 'p-abcdefgh' });
  const r = await closeBitgetPart(order, env, q.impl);
  assert.equal(r.ok, true);
  assert.equal(JSON.parse(q.calls[2].body).reduceOnly, 'YES');
});

test('partial close never closes the whole position', async () => {
  const q = queue(positions);
  const r = await closeBitgetPart({ symbol: 'SOLUSDT', side: 'LONG', size: '2', clientOrderId: 'p-abcdefgh' }, env, q.impl);
  assert.equal(r.ok, false);
  assert.equal(q.calls.length, 1);
});

test('maker entry falls back only when the post-only order is provably gone', async () => {
  const base = { base: 'https://api.bitget.com', credentials: { apiKey: 'k', apiSecret: 's', passphrase: 'p' },
    orderBody: { clientOid: 'order-123456' }, symbol: 'SOLUSDT', long: true, pricePlace: 1, waitMs: 1000, wait: async () => {} };
  const ticker = () => reply({ code: '00000', data: [{ bidPr: '99', askPr: '101' }] });
  const ok = () => reply({ code: '00000', data: { orderId: '1' } });
  const state = (s) => () => reply({ code: '00000', data: { orderId: '1', state: s, baseVolume: '0' } });
  const gone = await tryMakerEntry({ ...base, fetchImpl: queue(ticker, ok, state('live'), ok, state('canceled')).impl });
  assert.equal(gone.outcome, 'fallback');
  const unsure = await tryMakerEntry({ ...base, fetchImpl: queue(ticker, ok, state('live'), ok, () => reply({}, 500)).impl });
  assert.equal(unsure.outcome, 'unknown');
  assert.equal(makerWaitMs({}), 0);
});

test('TPSL guardian arms after profit, trails the favorable price and never loosens', () => {
  const p = { side: 'LONG', entryPrice: 100, markPrice: 100.2, stopLoss: null };
  assert.equal(guardStop(p, 0.4, 0.25), null);
  const first = guardStop({ ...p, markPrice: 101 }, 0.4, 0.25);
  assert.ok(first > 100.12 && first < 101);
  const higher = guardStop({ ...p, markPrice: 102, stopLoss: first }, 0.4, 0.25);
  assert.ok(higher > first && higher < 102);
  assert.equal(guardStop({ ...p, markPrice: 101.5, stopLoss: higher }, 0.4, 0.25), null,
    'a pullback never moves the existing stop down');
  const short = { side: 'SHORT', entryPrice: 100, markPrice: 99, stopLoss: null };
  const shortFirst = guardStop(short, 0.4, 0.25);
  assert.ok(shortFirst < 99.88 && shortFirst > 99);
  const shortHigherProfit = guardStop({ ...short, markPrice: 98, stopLoss: shortFirst }, 0.4, 0.25);
  assert.ok(shortHigherProfit < shortFirst && shortHigherProfit > 98);
});

test('server guardian submits only a profit-locking TPSL in live mode (stops switched on)', async () => {
  const calls = [];
  const fake = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes('/position/all-position')) return reply({
      code: '00000',
      data: [{ symbol: 'SOLUSDT', holdSide: 'long', total: '1', openPriceAvg: '100', markPrice: '101', stopLoss: '' }],
    });
    if (url.includes('/market/contracts')) return reply({ code: '00000', data: [{ pricePlace: '2' }] });
    return reply({ code: '00000', data: { orderId: 'tpsl-1' } });
  };
  const liveEnv = {
    ...env, STOP_LOSS_ENABLED: 'true', DEPT_GUARD_ENABLED: 'true', DEPT_GUARD_ARM_PCT: '0.4',
    DEPT_GUARD_TRAIL_PCT: '0.25', TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true',
  };
  const result = await runGuard(liveEnv, fake);
  assert.equal(result.enabled, true);
  assert.equal(result.moved.length, 1);
  assert.equal(result.moved[0].stop, '100.75');
  const body = JSON.parse(calls[2].init.body);
  assert.equal(body.planType, 'pos_loss');
  assert.equal(body.holdSide, 'long');
  assert.equal(body.triggerPrice, '100.75');
  assert.equal(body.triggerType, 'mark_price');
});

test('server TPSL guardian never touches positions outside live mode', async () => {
  let calls = 0;
  const result = await runGuard({
    ...env, DEPT_GUARD_ENABLED: 'true', TRADING_MODE: 'paper', LIVE_TRADING_ENABLED: 'true',
  }, async () => { calls++; throw new Error('must not call exchange'); });
  assert.deepEqual(result, { enabled: false, moved: [] });
  assert.equal(calls, 0);
});

test('runner endpoint rejects strangers and stale signals', async () => {
  const r = await deptRun({ request: new Request('https://x/api/strategy/dept-run', { method: 'POST', body: '{}' }), env: {} });
  assert.equal(r.status, 401);
  assert.equal(validateSignal({ symbol: 'SOLUSDT', side: 'LONG', botId: 'day_atlas', barT: 1, score: 70, tpPercent: 1, slPercent: 0.5 }), null);
});

test('a maker-first live entry still carries the structural stop (stops switched on)', async () => {
  const q = queue(
    () => reply({ code: '00000', data: [{ symbol: 'SOLUSDT', symbolStatus: 'normal', maxLever: '125', sizeMultiplier: '0.001', volumePlace: '3', pricePlace: '1', minTradeNum: '0.001', minTradeUSDT: '5' }] }),
    () => reply({ code: '00000' }),
    () => reply({ code: '00000', data: [{ bidPr: '99.9', askPr: '100.1' }] }),
    () => reply({ code: '00000', data: { orderId: 'm1' } }),
    () => reply({ code: '00000', data: { orderId: 'm1', state: 'filled' } }),
  );
  const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'SOLUSDT', side: 'LONG', leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };
  const r = await placeBitgetLiveOrder(order, { ...env, STOP_LOSS_ENABLED: 'true', MAKER_FIRST_MS: '1000' }, q.impl, 100);
  assert.equal(r.maker, true);
  assert.equal(r.protectionAccepted, true);
  const sent = JSON.parse(q.calls[3].body);
  assert.equal(sent.force, 'post_only');
  assert.equal(sent.presetStopLossPrice, '99.8');
});
