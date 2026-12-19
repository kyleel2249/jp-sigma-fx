import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers-d1.js';
import {
  estimatedWritesToday, guardDatabase, guardLevel, resetD1Guard, d1UsageSnapshot, RESEARCH_TABLES,
} from '../functions/_lib/d1-guard.js';

const NOW = Date.UTC(2026, 11, 15, 12);

function meteredDatabase(base) {
  const wrap = (statement, sql) => ({
    ...statement,
    bind: (...args) => wrap(statement.bind(...args), sql),
    run: async () => {
      const result = await statement.run();
      return { ...result, meta: { ...result.meta, rows_read: 0, rows_written: Number(result.meta?.changes) || 0 } };
    },
    all: async () => {
      const result = await statement.all();
      return { ...result, meta: { rows_read: result.results?.length || 0, rows_written: 0 } };
    },
  });
  return { ...base, prepare: (sql) => wrap(base.prepare(sql), sql) };
}

function insertCandle(db, at) {
  return db.prepare(`INSERT INTO fx_candle_observations
    (pair,timeframe,provider,candle_at,open,high,low,close,volume,fetched_at)
    VALUES (?1,'1h','bitget_usdt_futures',?2,1,1.1,0.9,1.05,10,?2)`).bind('EURUSD', at).run();
}

test('research writes are shed at the configured daily write threshold while essential order settings remain writable', async () => {
  resetD1Guard();
  const raw = meteredDatabase(makeD1());
  const env = { LEDGER_DB: raw, D1_DAILY_WRITE_BUDGET: '4', D1_SHED_START_PCT: '50' };
  guardDatabase(env, { now: () => NOW });

  await insertCandle(env.LEDGER_DB, 1);
  await insertCandle(env.LEDGER_DB, 2);
  assert.equal(estimatedWritesToday(NOW), 2);
  assert.equal(guardLevel(env, NOW), 'shedding');

  await assert.rejects(insertCandle(env.LEDGER_DB, 3), (e) => e.code === 'd1_read_budget' && e.reason === 'write_shedding');
  await env.LEDGER_DB.prepare('INSERT INTO user_trading_pairs (uid, symbols_json, updated_at) VALUES (?1, ?2, ?3)')
    .bind('owner', '["EURUSD"]', NOW).run();

  const snapshot = d1UsageSnapshot(env, NOW);
  assert.equal(snapshot.estimatedWritesToday, 3);
  assert.equal(snapshot.dailyWriteBudget, 4);
  assert.equal(snapshot.shedStartsAtWrite, 2);
  assert.equal(snapshot.tables.find((x) => x.table === 'fx_candle_observations').writes, 2);
});

test('a hard Cloudflare write-quota error stops subsequent reads and writes locally until reset', async () => {
  resetD1Guard();
  const base = makeD1();
  let writesAttempted = 0;
  const db = {
    ...base,
    prepare(sql) {
      const statement = base.prepare(sql);
      const wrap = (inner) => ({
        ...inner,
        bind: (...args) => wrap(inner.bind(...args)),
        run: async () => {
          writesAttempted += 1;
          throw new Error("Your account has exceeded D1's free tier daily row write limit [code: 7500]");
        },
      });
      return wrap(statement);
    },
  };
  const env = { LEDGER_DB: db };
  guardDatabase(env, { now: () => NOW });

  await assert.rejects(env.LEDGER_DB.prepare('INSERT INTO user_trading_pairs (uid, symbols_json, updated_at) VALUES (?1, ?2, ?3)')
    .bind('owner', '[]', NOW).run(), /7500/);
  await assert.rejects(env.LEDGER_DB.prepare('SELECT uid FROM user_trading_pairs').all(),
    (e) => e.code === 'd1_read_budget' && e.reason === 'exhausted');
  await assert.rejects(env.LEDGER_DB.prepare('INSERT INTO user_trading_pairs (uid, symbols_json, updated_at) VALUES (?1, ?2, ?3)')
    .bind('owner2', '[]', NOW).run(), (e) => e.code === 'd1_read_budget' && e.reason === 'exhausted');
  assert.equal(writesAttempted, 1, 'no repeated request reaches D1 after quota exhaustion');
});


test('permanent strategy idea audit records are never classified as shed-able research', () => {
  assert.equal(RESEARCH_TABLES.has('strategy_idea_audit'), false);
});
