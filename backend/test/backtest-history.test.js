import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as klines } from '../functions/api/market/klines.js';
import { getBitgetCfdCandles } from '../functions/_lib/bitget-cfd.js';

const ask = async (query) => {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response(JSON.stringify({ code: '00000', data: [['1000', '1', '1.1', '0.9', '1', '5', '5']] }), { status: 200 }); };
  try {
    const response = await klines({ request: new Request(`https://x/api/market/klines?exchange=bitget&symbol=EURUSDUSDT&interval=15m&${query}`), env: {} });
    return { status: response.status, seen };
  } finally { globalThis.fetch = original; }
};

test('klines with endTime reads Bitget history, at most 200 bars', async () => {
  const { status, seen } = await ask('limit=1000&endTime=1790000000000');
  assert.equal(status, 200);
  assert.match(seen[0], /history-candles\?.*endTime=1790000000000&limit=200/);
});

test('klines without endTime is unchanged and a bad endTime is refused', async () => {
  assert.match((await ask('limit=1000')).seen[0], /market\/candles\?.*limit=1000/);
  const bad = await ask('endTime=abc');
  assert.equal(bad.status, 400);
  assert.equal(bad.seen.length, 0);
});

test('historical CFD candles end before the requested time and skip the live cache', async () => {
  const H1 = 3_600_000, end = Date.UTC(2026, 9, 7, 12);
  const env = { BITGET_API_KEY: 'key1', BITGET_SECRET_KEY: 'sec1', BITGET_API_PASSPHRASE: 'pas1' };
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const newest = Math.floor(Number(new URL(url).searchParams.get('endTime')) / H1) * H1;
    return new Response(JSON.stringify({ code: '00000', data: Array.from({ length: 100 }, (_, i) => [String(newest - i * H1), '1', '1.1', '0.9', '1']) }), { status: 200 });
  };
  const first = await getBitgetCfdCandles(env, 'EURUSD', '1h', 100, end, { fetchImpl, cache: false });
  assert.equal(first.ok, true);
  assert.ok(first.candles.at(-1).t + H1 <= end);
  const before = calls;
  await getBitgetCfdCandles(env, 'EURUSD', '1h', 100, end, { fetchImpl, cache: false });
  assert.ok(calls > before);
});
