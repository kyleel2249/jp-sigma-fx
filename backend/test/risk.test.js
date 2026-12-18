import test from 'node:test';
import assert from 'node:assert/strict';
import { limitsFromEnv, validateOrder, validatePortfolioExposure } from '../functions/_lib/risk.js';

const weekday = new Date('2026-12-02T10:00:00Z'); // Wednesday
const saturday = new Date('2026-12-05T10:00:00Z');
const limits = { ...limitsFromEnv({}), allowedSymbols: ['GBPUSDUSDT'] };
const base = { clientOrderId: 'abcd-1234-efgh', symbol: 'GBPUSDUSDT', exchange: 'bitget', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.45, slPercent: 0.2 };

test('valid order passes', () => assert.equal(validateOrder(base, limits, weekday).ok, true));
test('Forex contract risk sizing remains deterministic on weekend timestamps', () => assert.equal(validateOrder(base, limits, saturday).ok, true));
test('bad fields collected', () => {
  const r = validateOrder({ ...base, symbol: 'btc usdt', side: 'X', capitalUsd: 0, leverage: 0, tpPercent: 0, slPercent: 9 }, limits, weekday);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 4);
});
test('no stop-loss or reward-to-risk amount is required for sizing', () => assert.equal(validateOrder({ ...base, tpPercent: 0.1, slPercent: 0 }, limits, weekday).ok, true));
test('requested notional determines position size without a risk budget', () => {
  const result = validateOrder({ ...base, slPercent: 0 }, limits, weekday);
  assert.equal(result.ok, true);
  assert.equal(result.order.positionNotionalUsd, 100);
  assert.equal(Object.hasOwn(result.order, 'riskBudgetUsd'), false);
});
test('no stop-distance sizing or fixed per-order notional cap is applied', () => {
  const wide = validateOrder({ ...base, capitalUsd: 30, leverage: 20, slPercent: 0 }, limits, weekday);
  assert.equal(wide.ok, true);
  assert.equal(wide.order.positionNotionalUsd, 600);
});
test('non-object body rejected', () => assert.equal(validateOrder(null, limits, weekday).ok, false));
test('legacy capital and per-order notional environment caps are ignored', () => {
  const l = limitsFromEnv({ MAX_CAPITAL_USD: '5', MAX_ORDER_NOTIONAL_USD: '5' });
  assert.equal(validateOrder(base, l, weekday).ok, true);
});



test('application portfolio exposure and position-count limits never block valid entries', () => {
  const current = Array.from({ length: 30 }, (_, i) => ({
    symbol: i % 2 ? 'GBPUSDUSDT' : 'EURUSDUSDT', size: 1, notionalUsd: 100000,
  }));
  const result = validatePortfolioExposure({ ...base, capitalUsd: 100000, leverage: 50 }, current, limits);
  assert.equal(result.ok, true);
  assert.equal(result.policy, 'application_exposure_limits_disabled');
});

test('unknown portfolio exposure does not create an application-level entry block', () => {
  const result = validatePortfolioExposure(base, [{ symbol: 'GBPUSDUSDT', size: 1, notionalUsd: null }], limits);
  assert.equal(result.ok, true);
});

test('application open-position count is not an admission limit', () => {
  const positions = Array.from({ length: 100 }, (_, i) => ({ symbol: `PAIR${i}USDT`, size: 1, notionalUsd: 10 }));
  assert.equal(validatePortfolioExposure(base, positions, limits).ok, true);
});


test('application leverage ceiling is removed; exchange validates contract leverage at execution', () => {
  const highLeverage = validateOrder({ ...base, leverage: 1000 }, limits, weekday);
  assert.equal(highLeverage.ok, true);
  assert.equal(Object.hasOwn(limits, 'maxLeverage'), false);
  assert.equal(Object.hasOwn(limits, 'minCapitalUsd'), false);
  assert.equal(Object.hasOwn(limits, 'maxOpenPositions'), false);
  assert.equal(Object.hasOwn(limits, 'maxTotalExposureUsd'), false);
  assert.equal(Object.hasOwn(limits, 'maxSymbolExposureUsd'), false);
});


test('legacy FX aliases normalize to the exact Bitget contract before validation', () => {
  const selected = { ...limits, allowedSymbols: ['GBPUSDT', 'EURUSDT', 'BRLUSDT'] };
  const gbp = validateOrder({ ...base, symbol: 'GBPUSDT' }, selected, weekday);
  const eur = validateOrder({ ...base, symbol: 'EURUSDT' }, selected, weekday);
  const brl = validateOrder({ ...base, symbol: 'BRLUSDT' }, selected, weekday);
  assert.equal(gbp.ok, true);
  assert.equal(gbp.order.symbol, 'GBPUSDUSDT');
  assert.equal(eur.ok, false);
  assert.equal(brl.ok, false);
});
