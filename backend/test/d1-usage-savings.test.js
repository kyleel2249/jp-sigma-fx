import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { persistCandleObservations, cachedCompletenessReport } from '../functions/_lib/fx-data-governance.js';

function setup() {
  const sql = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) sql.exec(readFileSync(new URL(f, dir), 'utf8'));
  const log = [];
  const stmt = (text, args = []) => ({
    bind: (...a) => stmt(text, a),
    async run() { log.push(text); const r = sql.prepare(text).run(...args); return { meta: { changes: Number(r.changes) } }; },
    async all() { log.push(text); return { results: sql.prepare(text).all(...args) }; },
    async first() { log.push(text); return sql.prepare(text).get(...args) ?? null; },
  });
  const env = { LEDGER_DB: { prepare: (t) => stmt(t), batch: async (s) => Promise.all(s.map((x) => x.run())) } };
  return { env, sql, log };
}

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 14, 8);
const bars = [0, 1, 2].map((i) => ({ t: T0 + i * HOUR, o: 1.1, h: 1.2, l: 1.0, c: 1.15, v: 1 }));

test('unchanged candles are not rewritten, changed ones are', async () => {
  const { env, sql } = setup();
  const changes = () => Number(sql.prepare('SELECT total_changes() AS n').get().n);
  const candleTimes = () => sql.prepare('SELECT fetched_at FROM fx_candle_observations ORDER BY candle_at').all().map((r) => Number(r.fetched_at));
  await persistCandleObservations(env, 'GBPUSD', '1h', 'bitget_usdt_futures', bars, 1000);
  const before = changes();
  await persistCandleObservations(env, 'GBPUSD', '1h', 'bitget_usdt_futures', bars, 2000);
  assert.equal(changes() - before, 2); // the two provider-stat rows only
  assert.deepEqual(candleTimes(), [1000, 1000, 1000]);
  await persistCandleObservations(env, 'GBPUSD', '1h', 'bitget_usdt_futures', [{ ...bars[2], c: 1.16 }], 3000);
  assert.deepEqual(candleTimes(), [1000, 1000, 3000]);
});

test('completeness report is reused, keeps freshness live and can be forced', async () => {
  const { env, log } = setup();
  const now = T0 + 3 * HOUR;
  await persistCandleObservations(env, 'GBPUSD', '1h', 'bitget_usdt_futures', bars, now);
  const first = await cachedCompletenessReport(env, 'GBPUSD', '1h', now);
  assert.equal(first.coverage.candles, 3);
  assert.equal(first.coverage.lastUpdate, now);

  await persistCandleObservations(env, 'GBPUSD', '1h', 'bitget_usdt_futures', [{ ...bars[2], t: T0 + 3 * HOUR }], now);
  log.length = 0;
  const cached = await cachedCompletenessReport(env, 'GBPUSD', '1h', now + 60_000);
  assert.equal(log.length, 2);
  assert.equal(cached.coverage.candles, 3);
  assert.equal(cached.coverage.lastAt, T0 + 3 * HOUR);

  assert.equal((await cachedCompletenessReport(env, 'GBPUSD', '1h', now + 60_000, { fresh: true })).coverage.candles, 4);
  assert.equal((await cachedCompletenessReport(env, 'GBPUSD', '1h', now + 7 * HOUR)).cachedAt, undefined);
});
