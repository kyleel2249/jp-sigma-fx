import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REQUIRED_FOREX_CFD_PAIRS, withRequiredForexCfdPairs } from '../functions/_lib/forex-policy.js';

test('all CFD and spot selections are discarded in perpetual-only mode', () => {
  assert.deepEqual([...REQUIRED_FOREX_CFD_PAIRS], []);
  assert.deepEqual(withRequiredForexCfdPairs([]), []);
  assert.deepEqual(withRequiredForexCfdPairs(['EURUSD.s']), []);
  assert.deepEqual(withRequiredForexCfdPairs(['AUDCAD.s', 'EURUSD.s']), []);
  assert.deepEqual(withRequiredForexCfdPairs(null), []);
  assert.deepEqual(withRequiredForexCfdPairs([1, 'GBPUSD.s']), []);
});

test('the CFD order route is hard-disabled before any Bitget CFD call', () => {
  const orders = fs.readFileSync(new URL('../functions/api/orders/forex-cfd.js', import.meta.url), 'utf8');
  assert.match(orders, /instrument_not_in_dedicated_perpetual_universe/);
  assert.match(orders, /Legacy CFD execution is retired/);
});

test('the CFD catalogue and saved selection endpoints report no tradable instruments', () => {
  const catalogue = fs.readFileSync(new URL('../functions/api/market/forex-instruments.js', import.meta.url), 'utf8');
  const settings = fs.readFileSync(new URL('../functions/api/settings/forex-pairs.js', import.meta.url), 'utf8');
  assert.match(catalogue, /instrumentPolicy:'GBPUSDUSDT_PERPETUAL_ONLY'/);
  assert.match(settings, /scalping:\[\],day:\[\]/);
});
