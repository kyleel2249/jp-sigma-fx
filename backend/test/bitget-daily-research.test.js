import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBitgetDaily, canonicalDailyPair } from '../functions/_lib/bitget-daily.js';
import { schedulerAuthorised } from '../functions/_lib/scheduler-auth.js';
import * as history from '../functions/api/market/fx-history.js';
import * as analysis from '../functions/api/market/fx-analysis.js';
import { makeD1 } from './helpers-d1.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const START = Math.floor(NOW / DAY) * DAY;
/** n closed daily bars ending yesterday, wobbling around 1.25 in Bitget's [ts,o,h,l,c,baseVol,quoteVol] shape. */
const bars = (n) => Array.from({ length: n }, (_, i) => {
  const t = START - (n - i) * DAY, c = 1.25 + Math.sin(i / 5) * 0.01 + (i % 3) * 0.0004;
  return [String(t), String(c - 0.001), String(c + 0.003), String(c - 0.003), String(c), '100', '125'];
});
const bitget = (data, status = 200) => async (url) => { bitget.urls.push(String(url)); return new Response(JSON.stringify({ code: '00000', data }), { status }); };
bitget.urls = [];
const get = (mod, query, fetchImpl) => mod.onRequestGet({ request: new Request(`https://x.test/api/market/fx?${query}`), env: {}, nowMs: NOW, fetchImpl });

test('daily history is read from Bitget GBPUSDUSDT USDT-FUTURES 1D candles only', async () => {
  bitget.urls = [];
  const r = await loadBitgetDaily({}, { limit: 60, now: NOW, fetchImpl: bitget(bars(60)) });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'bitget_usdt_futures');
  assert.equal(r.rows.length, 60);
  assert.equal(bitget.urls.length, 1);
  assert.match(bitget.urls[0], /api\.bitget\.com\/api\/v2\/mix\/market\/candles\?symbol=GBPUSDUSDT&productType=USDT-FUTURES&granularity=1D/);
  assert.ok(r.rows.every((row, i, a) => i === 0 || row.t > a[i - 1].t), 'oldest first');
});

test('a Bitget failure or stale/invalid candles is data_unavailable, never a substitute source', async () => {
  const down = await loadBitgetDaily({}, { now: NOW, fetchImpl: bitget([], 502) });
  assert.deepEqual([down.ok, down.status, down.reason], [false, 'data_unavailable', 'bitget_http_502']);
  const stale = await loadBitgetDaily({}, { now: NOW + 30 * DAY, fetchImpl: bitget(bars(40)) });
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /stale_feed|bitget_candles_rejected/);
  const junk = await loadBitgetDaily({}, { now: NOW, fetchImpl: async () => new Response('{"code":"40000"}') });
  assert.equal(junk.reason, 'bitget_invalid_candle_payload');
  const thrown = await loadBitgetDaily({}, { now: NOW, fetchImpl: async () => { throw new Error('network'); } });
  assert.equal(thrown.ok, false);
});

test('the still-forming daily bar is never used', async () => {
  const forming = [String(START), '1.25', '1.26', '1.24', '1.255', '1', '1'];
  const r = await loadBitgetDaily({}, { now: NOW, fetchImpl: bitget([...bars(10), forming]) });
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 10);
  assert.ok(r.rows.at(-1).t < START);
});

test('only GBPUSD (or its USDT contract name) is a supported research pair', () => {
  for (const p of ['GBPUSD', 'gbp/usd', 'GBPUSDUSDT', undefined]) assert.equal(canonicalDailyPair(p), 'GBPUSD');
  for (const p of ['EURUSD', 'XAUUSD', 'BTCUSDT']) assert.equal(canonicalDailyPair(p), null);
});

test('fx-history GET returns Bitget daily OHLCV, honours date filters, meta and csv', async () => {
  const f = bitget(bars(50));
  const res = await get(history, 'pair=GBPUSD&limit=10', f);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.kind, 'daily_ohlcv');
  assert.equal(body.count, 10);
  assert.match(body.source, /GBPUSDUSDT bitget_usdt_futures 1d/);
  assert.ok(['open', 'high', 'low', 'close', 'volume', 'date'].every((k) => k in body.rows[0]));
  const from = body.rows[5].date;
  const filtered = await (await get(history, `pair=GBPUSD&from=${from}`, f)).json();
  assert.ok(filtered.rows.every((r) => r.date >= from));
  const meta = await (await get(history, 'pair=GBPUSD&meta=1', f)).json();
  assert.equal(meta.rows, 50);
  const csv = await (await get(history, 'pair=GBPUSD&format=csv&limit=3', f)).text();
  assert.equal(csv.trim().split('\n').length, 4);
  assert.match(csv, /^date,open,high,low,close,volume/);
});

test('fx-history and fx-analysis reject unsupported pairs and bad dates before calling Bitget', async () => {
  let calls = 0; const f = async () => { calls++; return new Response('{}'); };
  assert.equal((await get(history, 'pair=EURUSD', f)).status, 400);
  assert.equal((await get(history, 'pair=GBPUSD&from=nope', f)).status, 400);
  assert.equal((await get(analysis, 'pair=XAUUSD', f)).status, 400);
  assert.equal(calls, 0);
});

test('fx-history and fx-analysis surface a Bitget outage as 502 data_unavailable', async () => {
  const h = await get(history, 'pair=GBPUSD', bitget([], 503));
  assert.equal(h.status, 502);
  assert.equal((await h.json()).status, 'data_unavailable');
  const a = await get(analysis, 'pair=GBPUSD', bitget([], 503));
  assert.equal(a.status, 502);
});

test('fx-analysis computes volatility and EWMA bands live from Bitget closes and is never tradable', async () => {
  const body = await (await get(analysis, 'pair=GBPUSD', bitget(bars(260)))).json();
  assert.equal(body.ok, true);
  assert.equal(body.status, 'ok');
  assert.equal(body.tradable, false);
  assert.equal(body.purpose, 'research');
  assert.equal(body.live.bars, 260);
  assert.ok(body.live.bands.length > 0);
  assert.ok(body.live.bands.every((b) => b.low < b.high));
});

test('fx-analysis reports short Bitget history instead of padding it from another source', async () => {
  const body = await (await get(analysis, 'pair=GBPUSD', bitget(bars(12)))).json();
  assert.equal(body.status, 'insufficient_history');
  assert.equal(body.have, 12);
  assert.equal(body.live, null);
});

test('third-party uploads to fx-history and fx-analysis are retired with HTTP 410', async () => {
  for (const mod of [history, analysis]) {
    const res = await mod.onRequestPost({ request: new Request('https://x.test/api/market/fx', { method: 'POST', body: '{}' }), env: {} });
    assert.equal(res.status, 410);
  }
});

test('scheduler token must be 32+ characters and match exactly', () => {
  const token = 'a'.repeat(32);
  const req = (v) => new Request('https://x.test', { headers: v === undefined ? {} : { 'x-gold-scheduler-token': v } });
  assert.equal(schedulerAuthorised(req(token), { DEPT_RUNNER_TOKEN: token }), true);
  assert.equal(schedulerAuthorised(req('b'.repeat(32)), { DEPT_RUNNER_TOKEN: token }), false);
  assert.equal(schedulerAuthorised(req(), { DEPT_RUNNER_TOKEN: token }), false);
  assert.equal(schedulerAuthorised(req('short'), { DEPT_RUNNER_TOKEN: 'short' }), false);
  assert.equal(schedulerAuthorised(req(token), {}), false);
});

test('the retired reference-rate table is dropped while the health-report cache table stays', () => {
  const db = makeD1()._raw;
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  assert.ok(!names.includes('fx_daily'));
  assert.ok(names.includes('fx_analysis_snapshot'));
  assert.ok(names.includes('fx_candle_observations'));
});

test('no source, config or app string still points at Twelve Data, Alpha Vantage or the FRED daily-rate history', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const SKIP = new Set(['node_modules', '.git', 'build', 'test', 'migrations', 'package-lock.json', 'remove-retired-settings.mjs']);
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(js|mjs|kt|kts|yml|toml|example|json)$/.test(entry.name) && entry.name !== '.dev.vars.example') continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/twelve.?data|twelvedata|alpha.?vantage|ALPHAVANTAGE|DEXUSUK|fred:DEXUSUK|fx_daily/i.test(text)) hits.push(path.relative(root, full));
    }
  };
  for (const dir of ['backend/functions', 'app/src/main', '.github']) if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir));
  for (const file of ['backend/.dev.vars.example', 'backend/wrangler.toml', '.env.example']) if (/twelve|alpha.?vantage/i.test(fs.readFileSync(path.join(root, file), 'utf8'))) hits.push(file);
  assert.deepEqual(hits, []);
});
