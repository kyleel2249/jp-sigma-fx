import test from 'node:test';
import assert from 'node:assert/strict';
import { entryPolicy } from '../functions/_lib/forex-policy.js';
import { cfdRiskPlan } from '../functions/_lib/bitget-cfd.js';
import { minLotAllowed } from '../functions/api/orders/forex-cfd.js';

const instrument = { stepVolume: '0.01', minVolume: 0.01, maxVolume: 100, contractSize: 100000, tickSize: 0.00001, tickValue: 1,
  initialMarginRateBuy: 0.002, initialMarginRateSell: 0.002, exchangeRate: 1, marginUsdRate: 1, digits: 5, leverage: 500, stopLevel: 0 };
const base = { instrument, ticker: { bid: 1.0999, ask: 1.1 }, account: { balance: 100, marginFree: 100, leverage: 500 },
  side: 'LONG', capitalUsd: 1, tpPercent: 0.64, slPercent: 0.32 };

test('calendar outage policy defaults to degraded and strict remains an explicit fail-closed override', () => {
  assert.equal(entryPolicy({}), 'degraded');
  assert.equal(entryPolicy({ ENTRY_POLICY: ' DEGRADED ' }), 'degraded');
  assert.equal(entryPolicy({ ENTRY_POLICY: ' OPEN ' }), 'degraded');
  assert.equal(entryPolicy({ ENTRY_POLICY: ' STRICT ' }), 'strict');
});

test('a risk budget below the smallest lot is refused without the fallback', () => {
  const plan = cfdRiskPlan(base);
  assert.equal(plan.ok, false);
  assert.deepEqual(plan.errors, ['risk_sized_volume_outside_instrument_limits']);
});

test('the fallback raises to the smallest lot and reports the real risk', () => {
  const plan = cfdRiskPlan({ ...base, allowMinLot: true });
  assert.equal(plan.ok, true);
  assert.equal(plan.qty, '0.01');
  assert.equal(plan.raisedToMinLot, true);
  assert.ok(plan.estimatedRiskUsd > plan.riskBudgetUsd);
});

test('the margin ceiling still applies to a raised order', () => {
  const plan = cfdRiskPlan({ ...base, allowMinLot: true, account: { balance: 100, marginFree: 1, leverage: 500 } });
  assert.deepEqual(plan.errors, ['required_margin_exceeds_cfd_allocation']);
});

test('the fallback is Demo only by default', () => {
  assert.equal(minLotAllowed({}, 'demo'), true);
  assert.equal(minLotAllowed({}, 'live'), false);
  assert.equal(minLotAllowed({ FX_CFD_ALLOW_MIN_LOT: 'all' }, 'live'), true);
  assert.equal(minLotAllowed({ FX_CFD_ALLOW_MIN_LOT: 'off' }, 'demo'), false);
});
