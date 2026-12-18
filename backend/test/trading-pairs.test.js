import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { allowedSymbolsFor, allowedSymbolsForSignals, normalizeSymbols, TRADING_SYMBOLS, isForexPerpetualSymbol } from '../functions/_lib/trading-universe.js';
import { onRequestPost, onRequestGet } from '../functions/api/settings/pairs.js';
import { validateOrder, limitsFromEnv } from '../functions/_lib/risk.js';
import { isTradableSymbol } from '../functions/_lib/trading-universe.js';
import { validateSignal, onRequestGet as selectedPairsGet } from '../functions/api/strategy/dept-run.js';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../migrations/0010_trading_pairs.sql', import.meta.url), 'utf8'));
  return { raw: db, prepare: (sql) => ({ all: async () => ({ results: db.prepare(sql).all() }), bind: (...a) => ({ first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }), run: async () => db.prepare(sql).run(...a) }) }) };
}

test('legacy and empty selections are narrowed to the dedicated contract', () => {
  assert.deepEqual(normalizeSymbols(['gbpusdt', 'GBPUSDUSDT']), ['GBPUSDUSDT']);
  assert.deepEqual(normalizeSymbols(['GBPUSDUSDT']), ['GBPUSDUSDT']);
  assert.deepEqual(normalizeSymbols(['BTCUSDT']), ['GBPUSDUSDT']);
  assert.equal(isForexPerpetualSymbol('EURUSDUSDT'), false);
  assert.equal(isForexPerpetualSymbol('GBPUSDUSDT'), true);
  assert.equal(isForexPerpetualSymbol('SOLUSDT'), false);
  assert.deepEqual(normalizeSymbols([]), ['GBPUSDUSDT']);
  assert.equal(normalizeSymbols(Array(100).fill('GBPUSDUSDT')).length, 1);
  for (const bad of [null, 'BTCUSDT', Array(101).fill('GBPUSDUSDT')]) assert.equal(normalizeSymbols(bad), null);
});

test('saved selection replaces the default and failures never widen it', async () => {
  const env = { LEDGER_DB: d1() };
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), ['GBPUSDUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('u1', '["GBPUSDUSDT"]');
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), ['GBPUSDUSDT']);
  env.LEDGER_DB.raw.prepare('UPDATE user_trading_pairs SET symbols_json=? WHERE uid=?').run('["BTCUSDT"]', 'u1');
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), ['GBPUSDUSDT']);
  assert.deepEqual(await allowedSymbolsFor(env, 'u2'), ['GBPUSDUSDT']);
  assert.deepEqual(await allowedSymbolsFor({ LEDGER_DB: { prepare: () => { throw new Error('d1 down'); } } }, 'u1'), ['GBPUSDUSDT']);
});

test('the pairs endpoint needs no sign-in and reports an unavailable database', async () => {
  const request = new Request('https://x/api/settings/pairs', { method: 'POST', body: '{"symbols":["GBPUSDUSDT"]}' });
  assert.equal((await onRequestPost({ request, env: {} })).status, 503);
  assert.equal((await onRequestGet({ request: new Request('https://x/api/settings/pairs'), env: {} })).status, 200);
});


test('signal research universe is pinned to GBPUSDUSDT regardless of stored selections', async () => {
  const env = { LEDGER_DB: d1() };
  assert.deepEqual(await allowedSymbolsForSignals(env), ['GBPUSDUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('u1', '["EURUSDUSDT"]');
  assert.deepEqual(await allowedSymbolsForSignals(env), ['GBPUSDUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 2)').run('u2', '["GBPUSDUSDT"]');
  assert.deepEqual((await allowedSymbolsForSignals(env)).sort(), ['GBPUSDUSDT']);
});

test('runner bootstrap endpoint requires its token and returns only selected pairs', async () => {
  const env = { DEPT_RUNNER_TOKEN: 'x'.repeat(40), LEDGER_DB: d1() };
  const denied = await selectedPairsGet({ request: new Request('https://x/api/strategy/dept-run'), env });
  assert.equal(denied.status, 401);
  const request = new Request('https://x/api/strategy/dept-run', { headers: { 'x-dept-runner-token': env.DEPT_RUNNER_TOKEN } });
  const empty = await selectedPairsGet({ request, env });
  assert.deepEqual((await empty.json()).symbols, ['GBPUSDUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('u1', '["EURUSDUSDT"]');
  const populated = await selectedPairsGet({ request, env });
  assert.deepEqual((await populated.json()).symbols, ['GBPUSDUSDT']);
});

test('runner signals follow the owner selection and are forex-only', () => {
  const now = Date.now();
  const s = { symbol: 'GBPUSDUSDT', side: 'LONG', botId: 'day_vector', barT: now - 1000, score: 80, tpPercent: 0.8, slPercent: 0.4, tags: ['forex_mtf_break_retest'] };
  assert.ok(validateSignal(s, now));
  assert.ok(validateSignal(s, now, ['GBPUSDUSDT']));
  assert.equal(validateSignal({ ...s, tags: [] }, now), null, 'non-MTF strategy signals are rejected');
  // A non-forex symbol is refused even if a caller lists it as allowed.
  for (const symbol of ['BTCUSDT', 'XAUUSDT', 'SOLUSDT', 'USDUSDT']) {
    assert.equal(validateSignal({ ...s, symbol }, now, [symbol]), null, symbol);
  }
});

test('order validation follows the selection', () => {
  const order = { clientOrderId: 'abcd-1234-efgh', exchange: 'bitget', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2 };
  assert.equal(validateOrder(order, limitsFromEnv({})).ok, false);
  assert.equal(validateOrder(order, { ...limitsFromEnv({}), allowedSymbols: normalizeSymbols(['BTCUSDT']) ?? [] }).ok, false);
  assert.equal(validateOrder({ ...order, symbol: 'GBPUSDUSDT' }, { ...limitsFromEnv({}), allowedSymbols: ['GBPUSDUSDT'] }).ok, true);
});

test('Forex-only universe refuses metals and crypto', () => {
  for (const s of ['XAUUSDT', 'XAUTUSDT', 'BTCUSDT']) assert.equal(isTradableSymbol(s, ['GBPUSDUSDT']), false, s);
});

test('legacy FX aliases migrate to their exact Bitget contracts and remain accepted at the order boundary', async () => {
  assert.deepEqual(normalizeSymbols(['GBPUSDT', 'EURUSDT', 'BRLUSDT']), ['GBPUSDUSDT']);
  const env = { LEDGER_DB: d1() };
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('legacy', '["GBPUSDT","EURUSDT","BRLUSDT"]');
  assert.deepEqual(await allowedSymbolsFor(env, 'legacy'), ['GBPUSDUSDT']);
  assert.equal(isTradableSymbol('GBPUSDT', ['GBPUSDUSDT']), true);
  assert.equal(isTradableSymbol('EURUSDT', ['EURUSDUSDT']), false);
  assert.equal(isTradableSymbol('BRLUSDT', ['USDBRLUSDT']), false);
});
