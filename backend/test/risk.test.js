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
  const r = validateOrder({ ...base, symbol: 'btc usdt', side: 'X', capitalUsd: 0.5, leverage: 100, slPercent: 9 }, limits, weekday);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 5);
});
test('reward-to-risk enforced', () => assert.equal(validateOrder({ ...base, tpPercent: 0.1 }, limits, weekday).ok, false));
test('structural stop determines risk-budget position size', () => {
  const result = validateOrder(base, limits, weekday);
  assert.equal(result.ok, true);
  assert.equal(result.order.riskBudgetUsd, 0.1);
  assert.equal(result.order.positionNotionalUsd, 50);
  assert.ok(result.order.positionNotionalUsd * (base.slPercent / 100) <= result.order.riskBudgetUsd + 1e-9);
});
test('risk-based size is bounded by leverage, configured notional, and per-trade risk', () => {
  const tight = validateOrder({ ...base, slPercent: 0.05 }, limits, weekday).order;
  assert.equal(tight.positionNotionalUsd, 100);
  const wide = validateOrder({ ...base, slPercent: 2 }, limits, weekday).order;
  assert.equal(wide.positionNotionalUsd, 5);
  const custom = limitsFromEnv({ RISK_PER_TRADE_PERCENT: '0.5' });
  assert.equal(validateOrder(base, custom, weekday).order.riskBudgetUsd, 0.05);
});
test('non-object body rejected', () => assert.equal(validateOrder(null, limits, weekday).ok, false));
test('env limits override defaults', () => {
  const l = limitsFromEnv({ MAX_CAPITAL_USD: '5' });
  assert.equal(validateOrder(base, l, weekday).ok, false);
});


test('server-side per-order notional ceiling is enforced', () => {
  const tooLarge = { ...base, capitalUsd: 30, leverage: 20 };
  assert.equal(validateOrder(tooLarge, limits, weekday).ok, false);
  assert.ok(validateOrder(tooLarge, limits, weekday).errors.some((e) => e.includes('order notional')));
});

test('server-side portfolio exposure checks open positions, total and symbol limits', () => {
  const current = [
    { symbol: 'GBPUSDUSDT', size: 1, notionalUsd: 300 },
    { symbol: 'EURUSD', size: 1, notionalUsd: 400 },
  ];
  const ok = validatePortfolioExposure({ ...base, capitalUsd: 10, leverage: 5 }, current, limits);
  assert.equal(ok.ok, true);
  const total = validatePortfolioExposure({ ...base, capitalUsd: 100, leverage: 20 }, current, limits);
  assert.equal(total.ok, false);
  assert.ok(total.errors.some((e) => e.includes('total exposure')));
  const symbol = validatePortfolioExposure({ ...base, capitalUsd: 40, leverage: 20 }, current, limits);
  assert.ok(symbol.errors.some((e) => e.includes('symbol exposure')));
});

test('portfolio exposure fails closed when an open position has unknown notional', () => {
  const result = validatePortfolioExposure(base, [{ symbol: 'GBPUSDUSDT', size: 1, notionalUsd: null }], limits);
  assert.equal(result.ok, false);
  assert.ok(result.errors[0].includes('unknown notional'));
});

test('portfolio exposure blocks when open-position count has reached its cap', () => {
  const positions = Array.from({ length: limits.maxOpenPositions }, (_, i) => ({
    symbol: `PAIR${i}USDT`, size: 1, notionalUsd: 10,
  }));
  const result = validatePortfolioExposure(base, positions, limits);
  assert.ok(result.errors.some((e) => e.includes('position count')));
});


test('default server limits permit the profit-first scalping profile', () => {
  assert.equal(limits.maxLeverage, 50);
  assert.equal(limits.maxSlPercent, 2.5);
  assert.equal(limits.riskPerTradePercent, 1);
  assert.equal(limits.maxOrderNotionalUsd, 500);
  assert.equal(limits.maxOpenPositions, 8);
  assert.equal(limits.maxTotalExposureUsd, 2500);
  assert.equal(limits.maxSymbolExposureUsd, 1000);
});


test('legacy FX aliases normalize to the exact Bitget contract before validation', () => {
  const selected = { ...limits, allowedSymbols: ['GBPUSDT', 'EURUSDT', 'BRLUSDT'] };
  const eur = validateOrder({ ...base, symbol: 'EURUSDT' }, selected, weekday);
  const brl = validateOrder({ ...base, symbol: 'BRLUSDT' }, selected, weekday);
  assert.equal(eur.ok, true);
  assert.equal(eur.order.symbol, 'EURUSDUSDT');
  assert.equal(brl.ok, true);
  assert.equal(brl.order.symbol, 'USDBRLUSDT');
});
