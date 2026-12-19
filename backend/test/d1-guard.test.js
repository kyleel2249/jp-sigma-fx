import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers-d1.js';
import { onRequest } from '../functions/api/_middleware.js';
import { DISTINCT_OBSERVED_PAIRS } from '../functions/api/market/data-health.js';
import {
  D1BudgetError, guardConfig, guardDatabase, tablesOf, isD1LimitError, d1UsageSnapshot, estimatedReadsToday, guardLevel,
  resetD1Guard, syncD1Usage, nextResetMs, dayOf, d1UsageHistory,
} from '../functions/_lib/d1-guard.js';

const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);

/** The SQLite-backed D1 stand-in, with the meta D1 reports (rows_read is the number of rows returned, a lower bound). */
function meteredD1(readsPer = null) {
  const base = makeD1();
  const calls = [];
  const wrap = (st, sql) => ({
    ...st,
    bind: (...p) => wrap(st.bind(...p), sql),
    all: async () => { calls.push(sql); const r = await st.all(); return { ...r, meta: { rows_read: readsPer ?? r.results.length, rows_written: 0 } }; },
    run: async () => { calls.push(sql); const r = await st.run(); return { ...r, meta: { ...r.meta, rows_read: 0, rows_written: r.meta.changes } }; },
    first: async () => { calls.push(sql); return st.first(); },
  });
  return { ...base, calls, prepare: (sql) => wrap(base.prepare(sql), sql) };
}

const envWith = (db, extra = {}) => ({ LEDGER_DB: db, ...extra });

test('free-tier guard defaults leave headroom and shed research before the account limit', () => {
  const cfg = guardConfig({});
  assert.equal(cfg.budget, 2_000_000);
  assert.equal(cfg.shedPct, 70);
});

test('tablesOf finds tables, ignores CTE names, and the loose-scan query reads only the observations table', () => {
  assert.deepEqual(tablesOf('SELECT a FROM x JOIN y ON 1 WHERE b IN (SELECT 1 FROM z)').sort(), ['x', 'y', 'z']);
  assert.deepEqual(tablesOf(DISTINCT_OBSERVED_PAIRS), ['fx_candle_observations']);
  assert.deepEqual(tablesOf('INSERT INTO order_ledger (a) VALUES (1)'), ['order_ledger']);
});

test('the limit error D1 raises is recognised from its message or code', () => {
  assert.equal(isD1LimitError(new Error("Your account has exceeded D1's free tier daily row read limit. [code: 7500]")), true);
  assert.equal(isD1LimitError(new Error('no such table: x')), false);
});

test('the loose index scan returns the same pairs as SELECT DISTINCT and reads far fewer rows', async () => {
  const db = makeD1();
  const ins = db.prepare('INSERT INTO fx_candle_observations (pair,timeframe,provider,candle_at,open,high,low,close,volume,fetched_at) VALUES (?1,?2,?3,?4,1,1,1,1,0,0)');
  for (const pair of ['EURUSD', 'GBPUSD', 'USDJPY']) for (let t = 0; t < 400; t += 1) await ins.bind(pair, '1h', 'bitget_usdt_futures', t).run();
  const fast = (await db.prepare(DISTINCT_OBSERVED_PAIRS).all()).results.map((r) => r.pair);
  const slow = (await db.prepare('SELECT DISTINCT pair FROM fx_candle_observations ORDER BY pair').all()).results.map((r) => r.pair);
  assert.deepEqual(fast, slow);
  assert.deepEqual(fast, ['EURUSD', 'GBPUSD', 'USDJPY']);
  const plan = db._raw.prepare(`EXPLAIN QUERY PLAN ${DISTINCT_OBSERVED_PAIRS}`).all().map((r) => r.detail).join(' | ');
  assert.match(plan, /USING (COVERING )?INDEX/i, plan);
});

test('guarded statements behave like the originals and are metered per table', async () => {
  resetD1Guard();
  const env = envWith(meteredD1());
  guardDatabase(env, { now: () => NOON });
  await env.LEDGER_DB.prepare('INSERT INTO user_trading_pairs (uid, symbols_json, updated_at) VALUES (?1, ?2, ?3)').bind('u1', '["EURUSD"]', 1).run();
  const row = await env.LEDGER_DB.prepare('SELECT symbols_json FROM user_trading_pairs WHERE uid = ?1').bind('u1').first();
  assert.equal(row.symbols_json, '["EURUSD"]');
  assert.equal(await env.LEDGER_DB.prepare('SELECT symbols_json FROM user_trading_pairs WHERE uid = ?1').bind('u1').first('symbols_json'), '["EURUSD"]');
  assert.equal(await env.LEDGER_DB.prepare('SELECT symbols_json FROM user_trading_pairs WHERE uid = ?1').bind('nobody').first(), null);
  await assert.rejects(env.LEDGER_DB.prepare('SELECT symbols_json FROM user_trading_pairs WHERE uid = ?1').bind('u1').first('missing'), /Column not found/);
  const snap = d1UsageSnapshot(env, NOON);
  const t = snap.tables.find((x) => x.table === 'user_trading_pairs');
  assert.equal(t.class, 'essential');
  assert.ok(t.reads >= 2 && t.writes === 1 && t.calls >= 4, JSON.stringify(t));
});

test('guarding is idempotent and leaves a database without prepare alone', () => {
  resetD1Guard();
  const env = envWith(meteredD1());
  guardDatabase(env); const once = env.LEDGER_DB; guardDatabase(env);
  assert.equal(env.LEDGER_DB, once);
  const none = { LEDGER_DB: {} };
  guardDatabase(none);
  assert.deepEqual(none.LEDGER_DB, {});
  const off = envWith(meteredD1(), { D1_GUARD: 'false' });
  const raw = off.LEDGER_DB; guardDatabase(off);
  assert.equal(off.LEDGER_DB, raw);
});

test('batch results are passed through and metered', async () => {
  resetD1Guard();
  const env = envWith(meteredD1()); guardDatabase(env, { now: () => NOON });
  const ins = (n) => env.LEDGER_DB.prepare('INSERT INTO user_trading_pairs (uid, symbols_json, updated_at) VALUES (?1, ?2, ?3)').bind(n, '[]', 1);
  const out = await env.LEDGER_DB.batch([ins('a'), ins('b')]);
  assert.equal(out.length, 2);
  const rows = await env.LEDGER_DB.prepare('SELECT COUNT(*) AS n FROM user_trading_pairs').first();
  assert.equal(rows.n, 2);
});

test('research reads are shed once the budget share is spent, essential ones never are', async () => {
  resetD1Guard();
  const env = envWith(meteredD1(1000), { D1_DAILY_READ_BUDGET: '5000', D1_SHED_START_PCT: '50' });
  guardDatabase(env, { now: () => NOON });
  const research = () => env.LEDGER_DB.prepare('SELECT pair FROM fx_candle_observations LIMIT 5').all();
  const essential = () => env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs LIMIT 5').all();
  await research();
  for (let i = 0; i < 3; i += 1) await essential(); // 3 x 1000 reads
  assert.equal(guardLevel(env, NOON), 'shedding');
  await assert.rejects(research(), (e) => e instanceof D1BudgetError && e.table === 'fx_candle_observations' && e.retryAt === nextResetMs(NOON));
  await env.LEDGER_DB.prepare('SELECT idea_id FROM strategy_idea_audit LIMIT 5').all(); // permanent decision audit remains readable while shedding
  await assert.rejects(env.LEDGER_DB.prepare('SELECT task FROM market_data_schedule LIMIT 5').all(), (e) => e instanceof D1BudgetError && e.table === 'market_data_schedule');
  await essential(); // still served
  await env.LEDGER_DB.prepare('INSERT INTO fx_provider_holds (provider, reason, until_ms) VALUES (?1, ?2, ?3)').bind('p', 'r', NOON + 1).run();
  assert.ok((await env.LEDGER_DB.prepare('SELECT provider FROM fx_provider_holds WHERE until_ms > ?1').bind(0).all()).results.length === 1, 'cache tables stay readable while shedding');
  assert.ok(d1UsageSnapshot(env, NOON).thisIsolate.shed >= 1);
});

test('internal D1 budget exhaustion sheds research reads but keeps essential reads available', async () => {
  resetD1Guard();
  const env = envWith(meteredD1(1_000), { D1_DAILY_READ_BUDGET: '2000', D1_SHED_START_PCT: '100' });
  guardDatabase(env, { now: () => NOON });
  const essential = () => env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs LIMIT 5').all();
  await essential();
  await essential();
  assert.equal(guardLevel(env, NOON), 'shedding');
  await assert.rejects(env.LEDGER_DB.prepare('SELECT pair FROM fx_candle_observations LIMIT 5').all(),
    (e) => e instanceof D1BudgetError && e.reason === 'shedding');
  await essential();
});

test('budget 0 disables shedding', async () => {
  resetD1Guard();
  const env = envWith(meteredD1(1_000_000), { D1_DAILY_READ_BUDGET: '0' });
  guardDatabase(env, { now: () => NOON });
  await env.LEDGER_DB.prepare('SELECT pair FROM fx_candle_observations').all();
  await env.LEDGER_DB.prepare('SELECT pair FROM fx_candle_observations').all();
  assert.equal(guardLevel(env, NOON), 'ok');
});

test("D1's own limit error pauses sheddable reads until 00:00 UTC and clears after the reset", async () => {
  resetD1Guard();
  const real = meteredD1();
  let limited = true;
  const env = envWith({ ...real, prepare: (sql) => {
    const st = real.prepare(sql);
    return { ...st, bind: (...p) => { const b = st.bind(...p); return { ...b, all: async () => { if (limited) throw new Error("exceeded D1's free tier daily row read limit [code: 7500]"); return b.all(); } }; } };
  } });
  guardDatabase(env, { now: () => NOON });
  await assert.rejects(env.LEDGER_DB.prepare('SELECT 1 FROM user_trading_pairs').bind().all(), /7500/);
  assert.equal(guardLevel(env, NOON), 'exhausted');
  await assert.rejects(env.LEDGER_DB.prepare('SELECT pair FROM fx_candle_observations').bind().all(), (e) => e instanceof D1BudgetError && e.reason === 'exhausted');
  await assert.rejects(env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all(), (e) => e instanceof D1BudgetError && e.reason === 'exhausted',
    'once Cloudflare enforces the account-wide quota, essential reads fail fast too');
  const reset = nextResetMs(NOON);
  assert.equal(d1UsageSnapshot(env, NOON).exhaustedUntil, new Date(reset).toISOString());
  limited = false;
  assert.equal(guardLevel(env, reset + 1), 'ok');
  await env.LEDGER_DB.prepare('SELECT pair FROM fx_candle_observations').bind().all();
});

test('cache tables are read through a short cache that a write clears', async () => {
  resetD1Guard();
  const db = meteredD1();
  const env = envWith(db); guardDatabase(env, { now: () => NOON });
  const read = () => env.LEDGER_DB.prepare('SELECT provider, reason, until_ms FROM fx_provider_holds WHERE until_ms > ?1').bind(0).all();
  assert.equal((await read()).results.length, 0);
  const before = db.calls.length;
  assert.equal((await read()).results.length, 0);
  assert.equal(db.calls.length, before, 'second read is served from the cache');
  await env.LEDGER_DB.prepare('INSERT INTO fx_provider_holds (provider, reason, until_ms) VALUES (?1, ?2, ?3)').bind('bitget_usdt_futures', 'rate_limit', 5).run();
  assert.equal((await read()).results.length, 1, 'a write invalidates the cached read');
  assert.equal(d1UsageSnapshot(env, NOON).cache.hits, 1);
});

test('usage is flushed to d1_usage_daily, summed across isolates and read back as history', async () => {
  resetD1Guard();
  const db = meteredD1(10); // every read statement reports 10 rows read
  const env = envWith(db); guardDatabase(env, { now: () => NOON });
  await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all();
  // another isolate already recorded 500 reads today
  db._raw.prepare('INSERT INTO d1_usage_daily (day, table_name, rows_read, rows_written, calls, shed, updated_at) VALUES (?, ?, 500, 0, 5, 0, 1)').run(dayOf(NOON), 'order_ledger');
  db._raw.prepare('INSERT INTO d1_usage_totals (day, rows_read, updated_at) VALUES (?, 500, 1)').run(dayOf(NOON));
  await syncD1Usage(env, NOON);
  const total = () => db._raw.prepare('SELECT SUM(rows_read) AS r FROM d1_usage_daily WHERE day = ?').get(dayOf(NOON)).r;
  const globalTotal = () => db._raw.prepare('SELECT rows_read FROM d1_usage_totals WHERE day = ?').get(dayOf(NOON)).rows_read;
  assert.equal(total(), 510, "this isolate's 10 reads are added to the other isolate's 500");
  assert.equal(globalTotal(), 510, 'the aggregate row tracks the cross-isolate total');
  assert.equal(estimatedReadsToday(NOON), 510, 'the estimate now covers both isolates');
  await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all();
  assert.equal(estimatedReadsToday(NOON), 520, 'unflushed reads are included');
  await syncD1Usage(env, NOON + 5 * 60_000 + 1);
  assert.equal(total(), 520);
  assert.equal(globalTotal(), 520);
  const history = await d1UsageHistory(env, 7, NOON + 5 * 60_000 + 1);
  assert.equal(history[0].day, dayOf(NOON));
  assert.equal(history[0].rowsRead, 520);
  assert.ok(history[0].calls >= 7);
});

test('daily aggregate is initialized from legacy per-table usage before the first flush', async () => {
  resetD1Guard();
  const db = meteredD1(10);
  const env = envWith(db); guardDatabase(env, { now: () => NOON });
  db._raw.prepare('INSERT INTO d1_usage_daily (day, table_name, rows_read, rows_written, calls, shed, updated_at) VALUES (?, ?, 321, 0, 3, 0, 1)').run(dayOf(NOON), 'order_ledger');
  await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all();
  await syncD1Usage(env, NOON);
  const aggregate = db._raw.prepare('SELECT rows_read FROM d1_usage_totals WHERE day = ?').get(dayOf(NOON));
  assert.equal(aggregate.rows_read, 331, 'the old 321 reads plus this isolate\'s 10 reads are preserved');
  assert.equal(estimatedReadsToday(NOON), 331);
});

test('a missing usage table never breaks queries and syncing backs off', async () => {
  resetD1Guard();
  const db = meteredD1(); db._raw.exec('DROP TABLE d1_usage_daily');
  const env = envWith(db); guardDatabase(env, { now: () => NOON });
  await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all();
  await syncD1Usage(env, NOON + 61_000); // must not throw
  const row = await env.LEDGER_DB.prepare('SELECT COUNT(*) AS n FROM user_trading_pairs').first();
  assert.equal(row.n, 0);
});

test('the day rolls over at 00:00 UTC and today starts from zero', async () => {
  resetD1Guard();
  const env = envWith(meteredD1(100)); let t = Date.UTC(2026, 11, 11, 23, 59, 0); guardDatabase(env, { now: () => t });
  await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all();
  assert.equal(d1UsageSnapshot(env, t).day, '2026-12-11');
  t = Date.UTC(2026, 11, 12, 0, 1, 0);
  assert.equal(d1UsageSnapshot(env, t).thisIsolate.reads, 0);
  assert.equal(d1UsageSnapshot(env, t).day, '2026-12-12');
});

test('middleware guards the binding, and a shed read becomes a 503 with the retry time while orders are untouched', async () => {
  resetD1Guard();
  const env = envWith(meteredD1(1000), { D1_DAILY_READ_BUDGET: '1000', D1_SHED_START_PCT: '10' });
  const ctx = (path, next, method = 'GET') => ({ request: new Request(`https://x.test${path}`, { method }), env, next, nowMs: NOON });
  const spend = await onRequest(ctx('/api/ping', async () => {
    assert.equal(env.LEDGER_DB.__d1guard, true, 'handlers see the guarded database');
    await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all();
    return Response.json({ ok: true });
  }));
  assert.equal(spend.status, 200);
  await env.LEDGER_DB.prepare('INSERT INTO user_trading_pairs (uid, symbols_json, updated_at) VALUES (?1, ?2, ?3)').bind('u', '[]', 1).run();
  await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all(); // 1 row read, but budget is tiny
  const res = await onRequest(ctx('/api/market/candle-history', async () => { await env.LEDGER_DB.prepare('SELECT candle_at FROM fx_candle_observations LIMIT 1').all(); return Response.json({ ok: true }); }));
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, 'd1_read_budget');
  assert.equal(body.retryAt, new Date(nextResetMs(NOON)).toISOString());
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  assert.ok(res.headers.get('x-content-type-options'), 'security headers still apply');
});

test('middleware converts Cloudflare D1 quota error 7500 into a clear fail-closed 503', async () => {
  resetD1Guard();
  const base = meteredD1();
  const db = {
    ...base,
    prepare: (sql) => {
      const wrap = (statement) => ({
        ...statement,
        bind: (...params) => wrap(statement.bind(...params)),
        all: async () => { throw new Error("Your account has exceeded D1's free tier daily row read limit [code: 7500]"); },
        first: async () => { throw new Error("Your account has exceeded D1's free tier daily row read limit [code: 7500]"); },
        run: async () => { throw new Error("Your account has exceeded D1's free tier daily row read limit [code: 7500]"); },
      });
      return wrap(base.prepare(sql));
    },
  };
  const env = envWith(db);
  const context = () => ({
    request: new Request('https://x.test/api/ping'),
    env,
    nowMs: NOON,
    next: async () => {
      await env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all();
      return Response.json({ ok: true });
    },
  });
  const first = await onRequest(context());
  assert.equal(first.status, 503);
  const body = await first.json();
  assert.equal(body.reason, 'exhausted');
  assert.match(body.message, /account-wide daily row allowance/);
  const second = await onRequest(context());
  assert.equal(second.status, 503, 'subsequent essential reads are rejected locally without another D1 request');
});

test('health reports the guard level without exposing table detail', async () => {
  resetD1Guard();
  const { onRequestGet: health } = await import('../functions/api/health.js');
  const body = await (await health({ env: {} })).json();
  assert.equal(body.d1.level, 'ok');
  assert.ok(body.d1.nextResetUtc.endsWith('T00:00:00.000Z'));
  assert.equal('tables' in body.d1, false);
});

test('d1-usage is open access: no sign-in is required', async () => {
  const { onRequestGet: usage } = await import('../functions/api/d1-usage.js');
  const res = await usage({ request: new Request('https://x.test/api/d1-usage'), env: {} });
  assert.equal(res.status, 200);
});
