import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { allowedSymbolsFor, normalizeSymbols, TRADING_SYMBOLS, isForexPerpetualSymbol } from '../functions/_lib/trading-universe.js';
import { onRequestPost, onRequestGet } from '../functions/api/settings/pairs.js';
import { validateOrder, limitsFromEnv } from '../functions/_lib/risk.js';
import { withDemoGold, isTradableSymbol } from '../functions/_lib/trading-universe.js';
import { validateSignal } from '../functions/api/strategy/dept-run.js';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../migrations/0010_trading_pairs.sql', import.meta.url), 'utf8'));
  return { raw: db, prepare: (sql) => ({ bind: (...a) => ({ first: async () => db.prepare(sql).get(...a) ?? null, run: async () => db.prepare(sql).run(...a) }) }) };
}

test('selection is validated; an empty one means trade nothing', () => {
  assert.deepEqual(normalizeSymbols(['gbpusdt', 'GBPUSDUSDT']), ['GBPUSDUSDT']);
  assert.deepEqual(normalizeSymbols(['GBPUSDUSDT']), ['GBPUSDUSDT']);
  assert.equal(normalizeSymbols(['BTCUSDT']), null);
  assert.equal(isForexPerpetualSymbol('EURUSDUSDT'), true);
  assert.equal(isForexPerpetualSymbol('SOLUSDT'), false);
  assert.deepEqual(normalizeSymbols([]), []);
  assert.equal(normalizeSymbols(Array(100).fill('GBPUSDUSDT')).length, 1);
  for (const bad of [null, 'BTCUSDT', ['BTCUSD'], ['A;DROP USDT'], Array(101).fill('GBPUSDUSDT')]) assert.equal(normalizeSymbols(bad), null);
});

test('saved selection replaces the default and failures never widen it', async () => {
  const env = { LEDGER_DB: d1() };
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), ['GBPUSDUSDT']);
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('u1', '["GBPUSDUSDT"]');
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), ['GBPUSDUSDT']);
  env.LEDGER_DB.raw.prepare('UPDATE user_trading_pairs SET symbols_json=? WHERE uid=?').run('["BTCUSDT"]', 'u1');
  assert.deepEqual(await allowedSymbolsFor(env, 'u1'), []);
  assert.deepEqual(await allowedSymbolsFor(env, 'u2'), ['GBPUSDUSDT']);
  assert.deepEqual(await allowedSymbolsFor({ LEDGER_DB: { prepare: () => { throw new Error('d1 down'); } } }, 'u1'), []);
});

test('the pairs endpoint requires sign-in', async () => {
  const request = new Request('https://x/api/settings/pairs', { method: 'POST', body: '{"symbols":["GBPUSDUSDT"]}' });
  assert.equal((await onRequestPost({ request, env: {} })).status, 401);
  assert.equal((await onRequestGet({ request: new Request('https://x/api/settings/pairs'), env: {} })).status, 401);
});

test('runner signals follow the owner selection', () => {
  const now = Date.now();
  const s = { symbol: 'BTCUSDT', side: 'LONG', botId: 'day_atlas', barT: now - 1000, score: 80, tpPercent: 0.8, slPercent: 0.4 };
  assert.equal(validateSignal(s, now), null);
  assert.ok(validateSignal(s, now, ['BTCUSDT']));
});

test('order validation follows the selection', () => {
  const order = { clientOrderId: 'abcd-1234-efgh', exchange: 'bitget', symbol: 'BTCUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2 };
  assert.equal(validateOrder(order, limitsFromEnv({})).ok, false);
  assert.equal(validateOrder(order, { ...limitsFromEnv({}), allowedSymbols: normalizeSymbols(['BTCUSDT']) ?? [] }).ok, false);
  assert.equal(validateOrder({ ...order, symbol: 'GBPUSDUSDT' }, { ...limitsFromEnv({}), allowedSymbols: ['GBPUSDUSDT'] }).ok, true);
});

test('Forex-only universe never widens for legacy Gold agents', () => {
  const base = ['GBPUSDUSDT'];
  assert.deepEqual(withDemoGold(base, { requestedMode: 'demo', strategyId: 'GOLD:XAUUSD' }), base);
  assert.deepEqual(withDemoGold(base, { requestedMode: 'live', strategyId: 'GOLD:XAUUSD' }), base);
  assert.deepEqual(withDemoGold(base, { requestedMode: 'demo', strategyId: 'DEPT:DAY' }), base);
  assert.deepEqual(withDemoGold(base, { strategyId: 'GOLD:XAUUSD' }), base);
});

test('legacy GBPUSDT selections migrate to the contract Bitget actually lists', async () => {
  assert.deepEqual(normalizeSymbols(['GBPUSDT']), ['GBPUSDUSDT']);
  const env = { LEDGER_DB: d1() };
  env.LEDGER_DB.raw.prepare('INSERT INTO user_trading_pairs VALUES (?, ?, 1)').run('legacy', '["GBPUSDT","eurusdusdt"]');
  assert.deepEqual(await allowedSymbolsFor(env, 'legacy'), ['GBPUSDUSDT', 'EURUSDUSDT']);
  // An order for the non-existent name is refused rather than silently rewritten.
  assert.equal(isTradableSymbol('GBPUSDT', ['GBPUSDUSDT']), false);
});
