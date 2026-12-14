import test from 'node:test';
import assert from 'node:assert/strict';
import { explainSignalValidation, validateSignal } from '../functions/api/strategy/dept-run.js';

const NOW = 1_800_000_000_000;

test('invalid shape is explained with exact filter and observed fields', () => {
  const result = explainSignalValidation({ symbol: 'bad!', side: 'BUY', botId: 'bad id' }, NOW, []);
  assert.equal(result.signal, null);
  assert.equal(result.classification, 'discarded');
  assert.ok(result.checks.some((c) => c.filter === 'signal_shape' && !c.passed));
  assert.match(result.reason, /signal_shape/);
});

test('stale signal bar is identified separately from instrument and score filters', () => {
  const result = explainSignalValidation({
    symbol: 'EURUSDT', side: 'LONG', botId: 'bot_vega', barT: NOW - 41 * 60_000,
    score: 70, tpPercent: 0.5, slPercent: 0.3,
  }, NOW, ['EURUSDT']);
  assert.equal(result.signal, null);
  assert.ok(result.checks.some((c) => c.filter === 'signal_freshness' && !c.passed));
  assert.ok(result.checks.find((c) => c.filter === 'signal_freshness').observed.ageMs > 40 * 60_000);
});

test('legacy validator preserves its null-or-sanitized-signal contract', () => {
  assert.equal(validateSignal(null, NOW, []), null);
  const result = explainSignalValidation({ symbol: 'EURUSDT', side: 'LONG', botId: 'bot_vega', barT: NOW, score: 80, tpPercent: 0.5, slPercent: 0.3 }, NOW, []);
  assert.equal(validateSignal({ symbol: 'EURUSDT', side: 'LONG', botId: 'bot_vega', barT: NOW, score: 80, tpPercent: 0.5, slPercent: 0.3 }, NOW, []), result.signal);
});
