import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSignal } from '../functions/api/strategy/dept-run.js';

const now = Date.now();
const base = { symbol: 'GBPUSDUSDT', side: 'LONG', botId: 'day_vector', barT: now - 60_000, score: 72, tpPercent: 2, slPercent: 1, tags: ['forex_mtf_break_retest', 'bos', 'day_council'] };

test('the Day council summary travels with the signal when it is well formed', () => {
  const s = validateSignal({ ...base, consensus: 72, supporters: ['Atlas', 'Vega', 'Sage'], dissenters: ['Lyra'] }, now);
  assert.equal(s.consensus, 72);
  assert.deepEqual(s.supporters, ['Atlas', 'Vega', 'Sage']);
  assert.deepEqual(s.dissenters, ['Lyra']);
});

test('malformed council fields are dropped, never trusted', () => {
  const s = validateSignal({ ...base, consensus: 900, supporters: ['<script>', 'Atlas', 7], dissenters: 'Lyra' }, now);
  assert.ok(s);
  assert.equal(s.consensus, undefined);
  assert.deepEqual(s.supporters, ['Atlas']);
  assert.equal(s.dissenters, undefined);
});

test('signals without a council summary are unchanged', () => {
  const s = validateSignal(base, now);
  assert.equal(s.consensus, undefined);
  assert.equal(s.supporters, undefined);
});
