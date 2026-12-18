import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSymbols, resolveSelectedSymbols } from '../scripts/selected-pairs.mjs';

const TOKEN = 'x'.repeat(40);
const reply = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });

test('manual research selection is pinned to GBPUSDUSDT', async () => {
  const out = await resolveSelectedSymbols({ RESEARCH_SYMBOLS: 'gbpusdusdt,GBPUSDUSDT' });
  assert.deepEqual(out.symbols, ['GBPUSDUSDT']);
  await assert.rejects(() => resolveSelectedSymbols({ RESEARCH_SYMBOLS: 'EURUSDUSDT,GBPUSDUSDT' }), /restricted to GBPUSDUSDT/);
});

test('an invalid manual contract is refused', async () => {
  await assert.rejects(() => resolveSelectedSymbols({ RESEARCH_SYMBOLS: 'BTC-PERP' }), /invalid contract/);
});

test('without a selection source it refuses instead of assuming a universe', async () => {
  await assert.rejects(() => resolveSelectedSymbols({}), /refusing to assume/);
});

test('the backend selection is read and empty legacy preferences still resolve the dedicated pair', async () => {
  const env = { BACKEND_BASE_URL: 'https://example.test/', DEPT_RUNNER_TOKEN: TOKEN };
  const full = await resolveSelectedSymbols(env, reply({ ok: true, symbols: ['GBPUSDUSDT'] }));
  assert.deepEqual(full.symbols, ['GBPUSDUSDT']);
  await assert.rejects(() => resolveSelectedSymbols(env, reply({ ok: true, symbols: ['EURUSDUSDT'] })), /violated the GBPUSDUSDT-only/);
  const empty = await resolveSelectedSymbols(env, reply({ ok: true, symbols: [] }));
  assert.deepEqual(empty.symbols, ['GBPUSDUSDT']);
});

test('an unreadable selection stops the run', async () => {
  const env = { BACKEND_BASE_URL: 'https://example.test', DEPT_RUNNER_TOKEN: TOKEN };
  await assert.rejects(() => resolveSelectedSymbols(env, reply({ ok: false }, 502)), /lookup failed/);
});

test('parseSymbols trims, upper-cases and de-duplicates', () => {
  assert.deepEqual(parseSymbols(' a, B ,a,,'), ['A', 'B']);
});
