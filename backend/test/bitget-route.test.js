import test from 'node:test';
import assert from 'node:assert/strict';
import { bitgetFetch, floorSize, priceToTick, relayConfig, isEgressBlock } from '../functions/_lib/bitget.js';
import { fetchLivePositions, placeBitgetLiveOrder } from '../functions/api/orders.js';
import { liveReadiness } from '../functions/api/health.js';
import { outcomeFromResponse } from '../functions/_lib/ledger.js';
import { createRelay } from '../../relay/server.mjs';

const TOKEN = 'r'.repeat(40);
const creds = { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
const live = { ...creds, TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: 'u1' };
const relayEnv = { ...live, BITGET_RELAY_URL: 'https://relay.example.com/bg/', BITGET_RELAY_TOKEN: TOKEN };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('sizes are floored to the multiplier without float loss', () => {
  assert.equal(floorSize(8.2, 0.1, 1), 8.2);
  assert.equal(floorSize(4.35, 0.01, 2), 4.35);
  assert.equal(floorSize(0.0129, 0.001, 3), 0.012);
});

test('prices respect priceEndStep', () => {
  assert.equal(priceToTick(60001.23, 1, '5'), '60001.0');
  assert.equal(priceToTick(60001.38, 1, '5'), '60001.5');
  assert.equal(priceToTick(1.23456, 4, undefined), '1.2346');
});

test('Bitget entry carries tick-aligned exits and exact size', async () => {
  let sent;
  const fake = async (url, init) => {
    if (url.includes('/contracts')) return reply({ code: '00000', data: [{ symbol: 'SOLUSDT', symbolStatus: 'normal', sizeMultiplier: '0.1', volumePlace: '1', pricePlace: '1', priceEndStep: '5' }] });
    if (url.includes('set-leverage')) return reply({ code: '00000' });
    sent = JSON.parse(init.body);
    return reply({ code: '00000', data: { orderId: '1' } });
  };
  const result = await placeBitgetLiveOrder({ clientOrderId: 'abcdefgh', symbol: 'SOLUSDT', side: 'LONG', leverage: 2, positionNotionalUsd: 820, tpPercent: 1.0007, slPercent: 0.5003 }, creds, fake, 100);
  assert.equal(result.ok, true);
  assert.equal(sent.size, '8.2');
  for (const price of [sent.presetStopSurplusPrice, sent.presetStopLossPrice]) assert.equal(Math.round(Number(price) * 10) % 5, 0);
});

test('relay carries Bitget traffic with its token and leaves other hosts alone', async () => {
  const seen = [];
  const f = bitgetFetch(relayEnv, async (url, init) => { seen.push([url, init.headers?.['x-relay-token']]); return reply({}); });
  await f('https://api.bitget.com/api/v2/mix/market/ticker?symbol=SOLUSDT', { cf: { cacheTtl: 1 } });
  await f('https://api.bybit.com/v5/market/tickers');
  assert.deepEqual(seen, [['https://relay.example.com/bg/api/v2/mix/market/ticker?symbol=SOLUSDT', TOKEN], ['https://api.bybit.com/v5/market/tickers', undefined]]);
});

test('a misconfigured relay sends nothing', async () => {
  assert.equal(relayConfig({ BITGET_RELAY_URL: 'http://relay.example.com', BITGET_RELAY_TOKEN: TOKEN }).error, 'invalid_bitget_relay_url');
  assert.equal(relayConfig({ BITGET_RELAY_URL: 'https://relay.example.com' }).error, 'bitget_relay_token_missing_or_short');
  let calls = 0;
  const f = bitgetFetch({ BITGET_RELAY_URL: 'nonsense' }, async () => { calls++; return reply({}); });
  await assert.rejects(() => f('https://api.bitget.com/api/v2/mix/market/tickers'));
  assert.equal(calls, 0);
});

test('an edge block is reported as such and recorded as not sent', async () => {
  const blocked = async () => reply({ cloudflare: 'block' }, 403);
  assert.equal(isEgressBlock(403, { cloudflare: 'block' }), true);
  assert.equal((await fetchLivePositions('bitget', creds, blocked)).error, 'bitget_egress_blocked');
  assert.equal(outcomeFromResponse(503, { ok: false, error: 'bitget_egress_blocked' }).status, 'rejected');
  const health = await liveReadiness(live, blocked);
  assert.equal(health.liveExecutionReady, false);
  assert.equal(health.bitgetEgressBlocked, true);
  assert.match(health.blockers[0], /deploy the relay/);
});

test('health is ready through a working relay', async () => {
  let target;
  const health = await liveReadiness(relayEnv, async (url) => { target = url; return reply({ code: '00000', data: [] }); });
  assert.equal(health.liveExecutionReady, true);
  assert.equal(health.bitgetRoute, 'relay');
  assert.deepEqual(health.blockers, []);
  assert.ok(target.startsWith('https://relay.example.com/bg/api/v2/'));
});

test('relay server enforces token and paths, strips unknown headers and reports lost responses as 504', async (t) => {
  let upstream;
  let fail = false;
  const server = createRelay({ token: TOKEN, log: () => {}, fetchImpl: async (url, init) => {
    if (fail) throw new Error('boom');
    upstream = { url, headers: init.headers, body: init.body?.toString() };
    return reply({ code: '00000' });
  } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const path = '/api/v2/mix/order/place-order';
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}${path}`, { method: 'POST' })).status, 401);
  const auth = { 'x-relay-token': TOKEN, 'access-key': 'k', 'x-extra': 'no' };
  assert.equal((await fetch(`${base}/api/v2/spot/wallet/withdrawal`, { method: 'POST', headers: auth })).status, 404);
  const ok = await fetch(`${base}${path}`, { method: 'POST', headers: auth, body: '{"a":1}' });
  assert.equal(ok.status, 200);
  assert.equal(upstream.url, `https://api.bitget.com${path}`);
  assert.equal(upstream.body, '{"a":1}');
  assert.equal(upstream.headers['access-key'], 'k');
  assert.equal(upstream.headers['x-relay-token'], undefined);
  assert.equal(upstream.headers['x-extra'], undefined);
  assert.equal((await fetch(`${base}${path}`, { method: 'POST', headers: auth, body: 'x'.repeat(20000) })).status, 413);
  fail = true;
  assert.equal((await fetch(`${base}${path}`, { method: 'POST', headers: auth, body: '{}' })).status, 504);
  assert.throws(() => createRelay({ token: 'short' }));
});
