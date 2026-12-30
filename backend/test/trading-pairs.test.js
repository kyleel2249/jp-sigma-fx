import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { allowedSymbolsFor, allowedSymbolsForSignals, normalizeSymbols, TRADING_SYMBOLS, isForexPerpetualSymbol, isTradableSymbol } from '../functions/_lib/trading-universe.js';
import { onRequestPost, onRequestGet } from '../functions/api/settings/pairs.js';
import { validateOrder, limitsFromEnv } from '../functions/_lib/risk.js';
import { validateSignal, onRequestGet as selectedPairsGet } from '../functions/api/strategy/dept-run.js';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../migrations/0010_trading_pairs.sql', import.meta.url), 'utf8'));
  return { raw: db, prepare: (sql) => ({ all: async () => ({ results: db.prepare(sql).all() }), bind: (...a) => ({ first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }), run: async () => db.prepare(sql).run(...a) }) }) };
}

test('the hard universe contains GBPUSD and Gold and normalizes only those contracts', () => {
  assert.deepEqual([...TRADING_SYMBOLS], ['GBPUSDUSDT', 'XAUUSDT']);
  assert.deepEqual(normalizeSymbols(['gbpusdt', 'GBPUSDUSDT', 'XAUUSDT']), ['GBPUSDUSDT', 'XAUUSDT']);
  assert.deepEqual(normalizeSymbols(['BTCUSDT']), []);
  assert.deepEqual(normalizeSymbols([]), []);
  assert.equal(normalizeSymbols(Array(100).fill('GBPUSDUSDT')).length, 1);
  for (const bad of [null, 'BTCUSDT', Array(101).fill('GBPUSDUSDT')]) assert.equal(normalizeSymbols(bad), null);
  assert.equal(isForexPerpetualSymbol('GBPUSDUSDT'), true);
  assert.equal(isForexPerpetualSymbol('XAUUSDT'), true);
  assert.equal(isForexPerpetualSymbol('XAUTUSDT'), false);
});

test('saved selections replace defaults and never widen the hard universe', async () => {
  const env = { LEDGER_DB: d1() };
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), ['GBPUSDUSDT', 'XAUUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('u1', '["XAUUSDT"]');
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), ['XAUUSDT']);
  env.LEDGER_DB.raw.prepare('UPDATE user_trading_pairs SET symbols_json=? WHERE uid=?').run('["BTCUSDT"]', 'u1');
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), []);
  assert.deepEqual(await allowedSymbolsFor(env, 'u2'), ['GBPUSDUSDT', 'XAUUSDT']);
  assert.deepEqual(await allowedSymbolsFor({ LEDGER_DB: { prepare: () => { throw new Error('d1 down'); } } }, 'u1'), ['GBPUSDUSDT', 'XAUUSDT']);
});

test('the pairs endpoint needs no sign-in and reports an unavailable database', async () => {
  const request = new Request('https://x/api/settings/pairs', { method: 'POST', body: '{"symbols":["GBPUSDUSDT","XAUUSDT"]}' });
  assert.equal((await onRequestPost({ request, env: {} })).status, 503);
  assert.equal((await onRequestGet({ request: new Request('https://x/api/settings/pairs'), env: {} })).status, 200);
});

test('signal research universe is the union of valid saved selections', async () => {
  const env = { LEDGER_DB: d1() };
  assert.deepEqual(await allowedSymbolsForSignals(env), ['GBPUSDUSDT', 'XAUUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('u1', '["XAUUSDT"]');
  assert.deepEqual(await allowedSymbolsForSignals(env), ['XAUUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 2)').run('u2', '["GBPUSDUSDT"]');
  assert.deepEqual(await allowedSymbolsForSignals(env), ['GBPUSDUSDT', 'XAUUSDT']);
});

test('runner bootstrap endpoint requires its token and returns only selected pairs', async () => {
  const env = { DEPT_RUNNER_TOKEN: 'x'.repeat(40), LEDGER_DB: d1() };
  const denied = await selectedPairsGet({ request: new Request('https://x/api/strategy/dept-run'), env });
  assert.equal(denied.status, 401);
  const request = new Request('https://x/api/strategy/dept-run', { headers: { 'x-dept-runner-token': env.DEPT_RUNNER_TOKEN } });
  const empty = await selectedPairsGet({ request, env });
  assert.deepEqual((await empty.json()).symbols, ['GBPUSDUSDT', 'XAUUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('u1', '["XAUUSDT"]');
  const populated = await selectedPairsGet({ request, env });
  assert.deepEqual((await populated.json()).symbols, ['XAUUSDT']);
});

test('runner signal validation accepts only the assigned GBPUSD and Gold strategies', () => {
  const now = Date.now();
  const gbp = { symbol: 'GBPUSDUSDT', side: 'LONG', botId: 'day_vector', barT: now - 1000, score: 80, tpPercent: 0.8, slPercent: 0.4, tags: ['forex_mtf_break_retest'] };
  const goldDay = { ...gbp, symbol: 'XAUUSDT', botId: 'gold_day', tags: ['gold_day', 'h4_trend'] };
  const goldScalp = { ...gbp, symbol: 'XAUUSDT', botId: 'gold_scalper', tags: ['gold_scalp', 'm5_ema_trend'] };
  assert.ok(validateSignal(gbp, now, ['GBPUSDUSDT']));
  assert.ok(validateSignal(goldDay, now, ['XAUUSDT']));
  assert.ok(validateSignal(goldScalp, now, ['XAUUSDT']));
  assert.equal(validateSignal({ ...goldDay, botId: 'day_vector' }, now, ['XAUUSDT']), null);
  assert.equal(validateSignal({ ...gbp, tags: [] }, now), null);
  for (const symbol of ['BTCUSDT', 'XAUTUSDT', 'SOLUSDT', 'USDUSDT']) {
    assert.equal(validateSignal({ ...gbp, symbol }, now, [symbol]), null, symbol);
  }
});

test('order validation follows the saved instrument selection', () => {
  const order = { clientOrderId: 'abcd-1234-efgh', exchange: 'bitget', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2 };
  assert.equal(validateOrder(order, limitsFromEnv({})).ok, false);
  assert.equal(validateOrder(order, { ...limitsFromEnv({}), allowedSymbols: normalizeSymbols(['BTCUSDT']) ?? [] }).ok, false);
  assert.equal(validateOrder({ ...order, symbol: 'GBPUSDUSDT' }, { ...limitsFromEnv({}), allowedSymbols: ['GBPUSDUSDT'] }).ok, true);
  assert.equal(validateOrder({ ...order, symbol: 'XAUUSDT' }, { ...limitsFromEnv({}), allowedSymbols: ['GBPUSDUSDT'] }).ok, false);
  assert.equal(isTradableSymbol('XAUUSDT', ['XAUUSDT']), true);
  assert.equal(isTradableSymbol('XAUUSDT', ['GBPUSDUSDT']), false);
});

test('only approved Gold, not tokenised Gold, is tradable', () => {
  assert.equal(isTradableSymbol('XAUUSDT'), true);
  for (const symbol of ['XAUTUSDT', 'BTCUSDT']) assert.equal(isTradableSymbol(symbol), false, symbol);
});

test('legacy FX aliases migrate to their exact Bitget contracts', async () => {
  assert.deepEqual(normalizeSymbols(['GBPUSDT', 'EURUSDT', 'BRLUSDT']), ['GBPUSDUSDT']);
  const env = { LEDGER_DB: d1() };
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('legacy', '["GBPUSDT","EURUSDT","BRLUSDT"]');
  assert.deepEqual(await allowedSymbolsFor(env, 'legacy'), ['GBPUSDUSDT']);
  assert.equal(isTradableSymbol('GBPUSDT', ['GBPUSDUSDT']), true);
  assert.equal(isTradableSymbol('EURUSDT', ['EURUSDUSDT']), false);
  assert.equal(isTradableSymbol('BRLUSDT', ['USDBRLUSDT']), false);
});
