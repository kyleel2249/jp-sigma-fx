import test from 'node:test';
import assert from 'node:assert/strict';
import { stopLossEnabled } from '../functions/_lib/stop-policy.js';
import { placeBitgetLiveOrder } from '../functions/api/orders.js';
import { runGuard } from '../functions/api/strategy/dept-run.js';
import { onRequestPost as trailing } from '../functions/api/positions/trailing-stop.js';

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const keys = { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };

test('stop-losses are off unless STOP_LOSS_ENABLED is exactly true', () => {
  assert.equal(stopLossEnabled({}), false);
  assert.equal(stopLossEnabled({ STOP_LOSS_ENABLED: 'false' }), false);
  assert.equal(stopLossEnabled({ STOP_LOSS_ENABLED: '1' }), false);
  assert.equal(stopLossEnabled({ STOP_LOSS_ENABLED: ' TRUE ' }), true);
});

function liveFake(sent) {
  return async (url, init) => {
    if (url.includes('/contracts')) return reply({ code: '00000', data: [{ symbol: 'SOLUSDT', symbolStatus: 'normal', maxLever: '125', sizeMultiplier: '0.001', volumePlace: '3', minTradeNum: '0.001', maxMarketOrderQty: '100', minTradeUSDT: '5', pricePlace: '1' }] });
    if (url.includes('set-leverage')) return reply({ code: '00000' });
    sent.push(JSON.parse(init.body));
    return reply({ code: '00000', data: { orderId: 'bg-1' } });
  };
}
const order = { clientOrderId: 'abcd-1234-efgh', symbol: 'SOLUSDT', side: 'LONG', capitalUsd: 10, leverage: 5, positionNotionalUsd: 50, tpPercent: 0.4, slPercent: 0.2 };

test('a live entry carries a take-profit and no stop-loss by default', async () => {
  const sent = [];
  const r = await placeBitgetLiveOrder(order, keys, liveFake(sent), 100);
  assert.equal(r.ok, true);
  assert.equal(r.stopLossPrice, null);
  assert.ok(r.takeProfitPrice > 100);
  assert.equal(sent.length, 1);
  assert.ok(Number(sent[0].presetStopSurplusPrice) > 100);
  assert.equal('presetStopLossPrice' in sent[0], false);
});

test('a short entry also omits the stop-loss and keeps the take-profit below entry', async () => {
  const sent = [];
  const r = await placeBitgetLiveOrder({ ...order, side: 'SHORT' }, keys, liveFake(sent), 100);
  assert.equal(r.ok, true);
  assert.ok(Number(sent[0].presetStopSurplusPrice) < 100);
  assert.equal('presetStopLossPrice' in sent[0], false);
});

test('the server guardian places nothing while stops are off', async () => {
  let called = 0;
  const env = { ...keys, DEPT_GUARD_ENABLED: 'true', TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true' };
  const r = await runGuard(env, async () => { called++; return reply({}); });
  assert.equal(r.enabled, false);
  assert.deepEqual(r.moved, []);
  assert.equal(called, 0);
});

test('the trailing-stop route places nothing and succeeds, so older apps do not close positions', async () => {
  const request = new Request('https://x.test/api/positions/trailing-stop', { method: 'POST', body: '{}' });
  const res = await trailing({ request, env: { ...keys } });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.ok, true);
  assert.equal(j.placed, false);
  assert.equal(j.reason, 'stop_losses_disabled');
});
