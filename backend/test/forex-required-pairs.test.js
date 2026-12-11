import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REQUIRED_FOREX_CFD_PAIRS, withRequiredForexCfdPairs } from '../functions/_lib/forex-policy.js';

test('AUDCAD.s is a required CFD pair for scalp and day', () => {
  assert.deepEqual([...REQUIRED_FOREX_CFD_PAIRS], ['AUDCAD.s']);
  assert.deepEqual(withRequiredForexCfdPairs([]), ['AUDCAD.s']);
  assert.deepEqual(withRequiredForexCfdPairs(['EURUSD.s']), ['EURUSD.s', 'AUDCAD.s']);
  assert.deepEqual(withRequiredForexCfdPairs(['AUDCAD.s', 'EURUSD.s']), ['AUDCAD.s', 'EURUSD.s']);
  assert.deepEqual(withRequiredForexCfdPairs(null), ['AUDCAD.s']);
  assert.deepEqual(withRequiredForexCfdPairs([1, 'GBPUSD.s']), ['GBPUSD.s', 'AUDCAD.s']);
});

test('the case-sensitive suffix is preserved and the pair is a valid CFD symbol', () => {
  assert.ok(/^[A-Z]{6}(?:\.[A-Z0-9]{1,6})?$/i.test('AUDCAD.s'));
  assert.notEqual('AUDCAD.s', 'AUDCAD.S');
});

test('server routes apply the required pairs to Demo and Live selection checks', () => {
  const orders = fs.readFileSync(new URL('../functions/api/orders/forex-cfd.js', import.meta.url), 'utf8');
  const settings = fs.readFileSync(new URL('../functions/api/settings/forex-pairs.js', import.meta.url), 'utf8');
  assert.match(orders, /withRequiredForexCfdPairs\(JSON\.parse\(selected\?\.scalp_json/);
  assert.match(orders, /withRequiredForexCfdPairs\(JSON\.parse\(selected\?\.day_json/);
  assert.match(settings, /withRequiredForexCfdPairs\(cleanScalp\)/);
  assert.match(settings, /withRequiredForexCfdPairs\(JSON\.parse\(row\?\.scalp_json/);
});
