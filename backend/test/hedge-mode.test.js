import test from 'node:test';
import assert from 'node:assert/strict';
import { utaTranslate } from '../functions/_lib/bitget-uta-futures.js';

const env = { BITGET_ACCOUNT_MODE: 'uta', BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
const ok = (data) => new Response(JSON.stringify({ code: '00000', data }));

async function enter(side, { switchable, held = [] }) {
  const calls = [];
  const send = async (input, init) => {
    const { pathname } = new URL(input);
    calls.push({ path: pathname, body: init.body ? JSON.parse(init.body) : null });
    if (pathname === '/api/v3/account/settings') return ok({ holdMode: 'one_way_mode' });
    if (pathname === '/api/v3/account/set-hold-mode' && !switchable) return new Response('{"code":"25010"}', { status: 400 });
    if (pathname === '/api/v3/position/current-position') return ok({ list: held });
    return ok({});
  };
  const body = JSON.stringify({ symbol: 'GBPUSDUSDT', side, tradeSide: 'open', orderType: 'market', size: '1', clientOid: 'entry-1234' });
  const response = await utaTranslate(env, new URL('https://api.bitget.com/api/v2/mix/order/place-order'),
    { method: 'POST', headers: { 'ACCESS-KEY': 'k' }, body }, send);
  return { calls, response, order: calls.find((c) => c.path === '/api/v3/trade/place-order')?.body };
}

for (const [side, posSide] of [['buy', 'long'], ['sell', 'short']]) {
  test(`a flat one-way account is switched to hedge mode before a ${posSide} entry`, async () => {
    const { calls, order } = await enter(side, { switchable: true });
    assert.deepEqual(calls.find((c) => c.path === '/api/v3/account/set-hold-mode').body, { holdMode: 'hedge_mode' });
    assert.equal(order.posSide, posSide);
  });
}

test('a refused switch never nets an entry against the opposite position', async () => {
  const { response, order } = await enter('sell', { switchable: false, held: [{ symbol: 'GBPUSDUSDT', posSide: 'long', total: '1' }] });
  assert.equal((await response.json()).code, 'one_way_opposite_position');
  assert.equal(order, undefined);
});

test('a refused switch still allows a one-way entry when nothing opposes it', async () => {
  const { order } = await enter('buy', { switchable: false });
  assert.equal(order.side, 'buy');
  assert.equal(order.posSide, undefined);
});
