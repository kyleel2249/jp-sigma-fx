import test from 'node:test';
import assert from 'node:assert/strict';
import { netProfitTriggerAllowed, placeNetProfitTpsl, validateSetTpsl } from '../functions/api/positions/set-tpsl.js';

const order = (planType, triggerPrice, side = 'LONG') => ({ symbol: 'GBPUSDUSDT', side, planType, triggerPrice });
const long = { entryPrice: 100, markPrice: 101 };
const short = { entryPrice: 100, markPrice: 99 };

test('only net-profit triggers on the right side of the mark are allowed', () => {
  assert.equal(netProfitTriggerAllowed(order('pos_loss', '100.5'), long), true);
  assert.equal(netProfitTriggerAllowed(order('pos_loss', '99'), long), false, 'a loss-side stop is never placed');
  assert.equal(netProfitTriggerAllowed(order('pos_loss', '100.1'), long), false, 'inside the cost band is not profit');
  assert.equal(netProfitTriggerAllowed(order('pos_loss', '101.5'), long), false, 'a stop past the mark would fire at once');
  assert.equal(netProfitTriggerAllowed(order('pos_profit', '102'), long), true);
  assert.equal(netProfitTriggerAllowed(order('pos_profit', '100.8'), long), false);
  assert.equal(netProfitTriggerAllowed(order('pos_loss', '99.5', 'SHORT'), short), true);
  assert.equal(netProfitTriggerAllowed(order('pos_profit', '98', 'SHORT'), short), true);
  assert.equal(netProfitTriggerAllowed(order('pos_loss', '101', 'SHORT'), short), false);
});

test('request validation', () => {
  const ok = { exchange: 'bitget', symbol: 'GBPUSDUSDT', side: 'LONG', planType: 'pos_loss', triggerPrice: '1.25' };
  assert.ok(validateSetTpsl(ok));
  assert.equal(validateSetTpsl({ ...ok, planType: 'other' }), null);
  assert.equal(validateSetTpsl({ ...ok, triggerPrice: '-1' }), null);
  assert.equal(validateSetTpsl({ ...ok, exchange: 'x' }), null);
});

test('retries with the one-way hold side and reports a refusal honestly', async () => {
  const sent = [];
  const fake = (accept) => async (url, init) => {
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (!init?.method) return reply({ code: '00000', data: [{ symbol: 'GBPUSDUSDT', holdSide: 'long', total: '10', openPriceAvg: '100', markPrice: '101' }] });
    const body = JSON.parse(init.body);
    sent.push(body.holdSide);
    return reply(body.holdSide === accept ? { code: '00000', data: {} } : { code: '40019', msg: 'no' });
  };
  const env = { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
  assert.deepEqual(await placeNetProfitTpsl(order('pos_loss', '100.5'), env, fake('buy')), { ok: true });
  assert.deepEqual(sent, ['long', 'buy']);
  const refused = await placeNetProfitTpsl(order('pos_loss', '100.5'), env, fake('none'));
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'bitget_tpsl_rejected:40019');
  const loss = await placeNetProfitTpsl(order('pos_loss', '99'), env, fake('long'));
  assert.equal(loss.error, 'trigger_not_in_net_profit');
});
