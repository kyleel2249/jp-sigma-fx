import test from 'node:test';
import assert from 'node:assert/strict';
import { entryPolicy } from '../functions/_lib/forex-policy.js';
import { cfdRiskPlan } from '../functions/_lib/bitget-cfd.js';

const instrument = { stepVolume: '0.01', minVolume: 0.01, maxVolume: 100, contractSize: 100000, tickSize: 0.00001, tickValue: 1,
  initialMarginRateBuy: 0.002, initialMarginRateSell: 0.002, exchangeRate: 1, marginUsdRate: 1, digits: 5, leverage: 500, stopLevel: 0 };
const base = { instrument, ticker: { bid: 1.0999, ask: 1.1 }, account: { balance: 100, marginFree: 100, leverage: 500 },
  side: 'LONG', capitalUsd: 1, tpPercent: 0.64 };

test('calendar outage policy defaults to degraded and strict remains an explicit fail-closed override', () => {
  assert.equal(entryPolicy({}), 'degraded');
  assert.equal(entryPolicy({ ENTRY_POLICY: ' DEGRADED ' }), 'degraded');
  assert.equal(entryPolicy({ ENTRY_POLICY: ' OPEN ' }), 'degraded');
  assert.equal(entryPolicy({ ENTRY_POLICY: ' STRICT ' }), 'strict');
});

test('small requested notional is raised to the exchange minimum lot', () => {
  const plan = cfdRiskPlan(base);
  assert.equal(plan.ok, true);
  assert.equal(plan.qty, '0.01');
  assert.equal(plan.raisedToMinLot, true);
  assert.ok(plan.notionalUsd >= 5);
});

test('exchange minimum lot still requires sufficient available margin', () => {
  const plan = cfdRiskPlan({ ...base, account: { balance: 100, marginFree: 0.01, leverage: 500 } });
  assert.equal(plan.ok, false);
  assert.ok(plan.errors.includes('insufficient_available_margin_for_exchange_minimum_or_requested_size'));
});
