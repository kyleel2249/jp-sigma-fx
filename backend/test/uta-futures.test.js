import test from 'node:test';
import assert from 'node:assert/strict';
import { utaTranslate, utaClientOid, isClassicPrivateCall } from '../functions/_lib/bitget-uta-futures.js';

const env = { BITGET_ACCOUNT_MODE: 'uta', BITGET_API_KEY: 'k', BITGET_API_SECRET: 's', BITGET_API_PASSPHRASE: 'p' };
const ok = (data) => new Response(JSON.stringify({ code: '00000', data }));
const classic = (path, body) => [new URL(`https://api.bitget.com/api/v2/mix/${path}`), body ? { method: 'POST', headers: { 'ACCESS-KEY': 'k' }, body: JSON.stringify(body) } : { method: 'GET', headers: { 'ACCESS-KEY': 'k' } }];

function exchange(handlers) {
  const calls = [];
  const send = async (input, init) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, query: url.searchParams, body: init.body ? JSON.parse(init.body) : null });
    return (handlers[url.pathname] || (() => ok({})))();
  };
  return { calls, send };
}
const settings = (holdMode) => ({ '/api/v3/account/settings': () => ok({ holdMode }) });

test('only signed Classic mix calls in uta mode are translated', () => {
  const [url, init] = classic('order/place-order', {});
  assert.equal(isClassicPrivateCall(env, url, init), true);
  assert.equal(isClassicPrivateCall({}, url, init), false);
  assert.equal(isClassicPrivateCall(env, url, {}), false);
});

test('long client ids are shortened deterministically', async () => {
  const id = 'x'.repeat(50);
  assert.equal((await utaClientOid(id)).length, 32);
  assert.equal(await utaClientOid(id), await utaClientOid(id));
  assert.equal(await utaClientOid('short-id'), 'short-id');
});

test('entry in hedge mode keeps the caller id in the answer', async () => {
  const id = 'a'.repeat(40);
  const { calls, send } = exchange({ ...settings('hedge_mode'), '/api/v3/trade/place-order': () => ok({ orderId: '1', clientOid: 'h' }) });
  const response = await utaTranslate(env, ...classic('order/place-order', { symbol: 'EURUSDUSDT', side: 'sell', tradeSide: 'open', orderType: 'market', size: '2', clientOid: id, presetStopSurplusPrice: '1.1' }), send);
  const sent = calls[1].body;
  assert.equal(sent.side, 'sell');
  assert.equal(sent.posSide, 'short');
  assert.equal(sent.qty, '2');
  assert.equal(sent.takeProfit, '1.1');
  assert.equal(sent.clientOid.length, 32);
  assert.equal((await response.json()).data.clientOid, id);
});

test('both Classic close forms reduce the right position', async () => {
  for (const [mode, body] of [
    ['one_way_mode', { side: 'buy', tradeSide: 'close' }],
    ['one_way_mode', { side: 'sell', reduceOnly: 'YES' }],
    ['hedge_mode', { side: 'buy', tradeSide: 'close' }],
  ]) {
    const { calls, send } = exchange(settings(mode));
    await utaTranslate(env, ...classic('order/place-order', { symbol: 'EURUSDUSDT', orderType: 'market', size: '1', clientOid: 'close-123', ...body }), send);
    const sent = calls[1].body;
    assert.equal(sent.side, 'sell');
    if (mode === 'hedge_mode') assert.equal(sent.posSide, 'long');
    else assert.equal(sent.reduceOnly, 'yes');
  }
});

test('no order is sent when account settings cannot be read', async () => {
  const { calls, send } = exchange({ '/api/v3/account/settings': () => new Response('{"code":"40014"}', { status: 400 }) });
  const response = await utaTranslate(env, ...classic('order/place-order', { symbol: 'EURUSDUSDT', side: 'buy', orderType: 'market', size: '1', clientOid: 'abcdefgh' }), send);
  assert.equal(response.status, 400);
  assert.equal(calls.length, 1);
});

test('positions carry take-profit from pending strategy orders', async () => {
  const { send } = exchange({
    '/api/v3/position/current-position': () => ok({ list: [{ symbol: 'GBPUSDUSDT', posSide: 'long', total: '3', avgPrice: '1.3' }] }),
    '/api/v3/trade/unfilled-strategy-orders': () => ok([{ symbol: 'GBPUSDUSDT', posSide: 'long', takeProfit: '1.4' }]),
  });
  const [row] = (await (await utaTranslate(env, ...classic('position/all-position?productType=USDT-FUTURES'), send)).json()).data;
  assert.equal(row.holdSide, 'long');
  assert.equal(row.openPriceAvg, '1.3');
  assert.equal(row.takeProfit, '1.4');
});

test('order lookup maps the UTA fields', async () => {
  const { send } = exchange({ '/api/v3/trade/order-info': () => ok({ orderId: '9', orderStatus: 'filled', cumExecQty: '2', avgPrice: '1.1' }) });
  const { data } = await (await utaTranslate(env, ...classic('order/detail?symbol=EURUSDUSDT&clientOid=abcdefgh'), send)).json();
  assert.deepEqual([data.state, data.baseVolume, data.priceAvg], ['filled', '2', '1.1']);
});

test('an existing protection order is modified, not duplicated', async () => {
  const { calls, send } = exchange({ ...settings('hedge_mode'), '/api/v3/trade/unfilled-strategy-orders': () => ok([{ symbol: 'EURUSDUSDT', posSide: 'long', takeProfit: '1.1', orderId: '7' }]) });
  await utaTranslate(env, ...classic('order/place-tpsl-order', { symbol: 'EURUSDUSDT', holdSide: 'long', planType: 'pos_profit', triggerPrice: '1.2', clientOid: 'tp-123456' }), send);
  assert.equal(calls.at(-1).path, '/api/v3/trade/modify-strategy-order');
  assert.equal(calls.at(-1).body.orderId, '7');
});
