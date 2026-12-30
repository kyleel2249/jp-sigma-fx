import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSymbols, resolveSelectedSymbols } from '../scripts/selected-pairs.mjs';

const TOKEN = 'x'.repeat(40);
const reply = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });

test('manual research selection accepts only GBPUSDUSDT and XAUUSDT', async () => {
  const out = await resolveSelectedSymbols({ RESEARCH_SYMBOLS: 'gbpusdusdt,GBPUSDUSDT' });
  assert.deepEqual(out.symbols, ['GBPUSDUSDT']);
  const gold = await resolveSelectedSymbols({ RESEARCH_SYMBOLS: 'xauusdt,GBPUSDUSDT' });
  assert.deepEqual(gold.symbols, ['XAUUSDT', 'GBPUSDUSDT']);
  await assert.rejects(() => resolveSelectedSymbols({ RESEARCH_SYMBOLS: 'EURUSDUSDT,GBPUSDUSDT' }), /supports GBPUSDUSDT and XAUUSDT/);
});

test('an invalid manual contract is refused', async () => {
  await assert.rejects(() => resolveSelectedSymbols({ RESEARCH_SYMBOLS: 'BTC-PERP' }), /invalid contract/);
});

test('without a selection source it refuses instead of assuming a universe', async () => {
  await assert.rejects(() => resolveSelectedSymbols({}), /refusing to assume/);
});

test('the backend selection is read without widening the supported instrument set', async () => {
  const env = { BACKEND_BASE_URL: 'https://example.test/', DEPT_RUNNER_TOKEN: TOKEN };
  const full = await resolveSelectedSymbols(env, reply({ ok: true, symbols: ['GBPUSDUSDT'] }));
  assert.deepEqual(full.symbols, ['GBPUSDUSDT']);
  await assert.rejects(() => resolveSelectedSymbols(env, reply({ ok: true, symbols: ['EURUSDUSDT'] })), /unsupported research instrument/);
  const gold = await resolveSelectedSymbols(env, reply({ ok: true, symbols: ['XAUUSDT', 'GBPUSDUSDT'] }));
  assert.deepEqual(gold.symbols, ['XAUUSDT', 'GBPUSDUSDT']);
  const empty = await resolveSelectedSymbols(env, reply({ ok: true, symbols: [] }));
  assert.deepEqual(empty.symbols, []);
});

test('an unreadable selection stops the run', async () => {
  const env = { BACKEND_BASE_URL: 'https://example.test', DEPT_RUNNER_TOKEN: TOKEN };
  await assert.rejects(() => resolveSelectedSymbols(env, reply({ ok: false }, 502)), /lookup failed/);
});

test('parseSymbols trims, upper-cases and de-duplicates', () => {
  assert.deepEqual(parseSymbols(' a, B ,a,,'), ['A', 'B']);
});
