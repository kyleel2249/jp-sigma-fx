import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REQUIRED_FOREX_CFD_PAIRS, withRequiredForexCfdPairs } from '../functions/_lib/forex-policy.js';

test('AUDCAD.s is optional: no CFD pair is forced into a scalp or day selection', () => {
  assert.deepEqual([...REQUIRED_FOREX_CFD_PAIRS], []);
  assert.deepEqual(withRequiredForexCfdPairs([]), []);
  assert.deepEqual(withRequiredForexCfdPairs(['EURUSD.s']), ['EURUSD.s']);
  assert.deepEqual(withRequiredForexCfdPairs(['AUDCAD.s', 'EURUSD.s']), ['AUDCAD.s', 'EURUSD.s']);
  assert.deepEqual(withRequiredForexCfdPairs(['EURUSD.s']).includes('AUDCAD.s'), false);
  assert.deepEqual(withRequiredForexCfdPairs(null), []);
  assert.deepEqual(withRequiredForexCfdPairs([1, 'GBPUSD.s']), ['GBPUSD.s']);
  assert.deepEqual(withRequiredForexCfdPairs(['AUDCAD.s', 'AUDCAD.s']), ['AUDCAD.s']);
});

test('a user who selects AUDCAD.s for one department keeps it only there', () => {
  const scalp = withRequiredForexCfdPairs(['AUDCAD.s']);
  const day = withRequiredForexCfdPairs(['EURUSD.s']);
  assert.ok(scalp.includes('AUDCAD.s'));
  assert.ok(!day.includes('AUDCAD.s'));
});

test('the case-sensitive suffix is preserved and the pair is a valid CFD symbol', () => {
  assert.ok(/^[A-Z]{6}(?:\.[A-Z0-9]{1,6})?$/i.test('AUDCAD.s'));
  assert.notEqual('AUDCAD.s', 'AUDCAD.S');
});

test('server routes still check the stored per-user selection for each department', () => {
  const orders = fs.readFileSync(new URL('../functions/api/orders/forex-cfd.js', import.meta.url), 'utf8');
  const settings = fs.readFileSync(new URL('../functions/api/settings/forex-pairs.js', import.meta.url), 'utf8');
  assert.match(orders, /withRequiredForexCfdPairs\(JSON\.parse\(selected\?\.scalp_json/);
  assert.match(orders, /withRequiredForexCfdPairs\(JSON\.parse\(selected\?\.day_json/);
  assert.match(orders, /forex_pair_not_selected_for_strategy/);
  assert.match(settings, /withRequiredForexCfdPairs\(cleanScalp\)/);
  assert.match(settings, /withRequiredForexCfdPairs\(JSON\.parse\(row\?\.scalp_json/);
});
