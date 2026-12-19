import test from 'node:test';
import assert from 'node:assert/strict';
import { FOREX_STRATEGY_ID, GBPUSD_STRATEGY_NAME, isGbpUsdSymbol, gbpUsdStrategyRefusal, isAutomatedOrderIntent } from '../functions/_lib/forex-policy.js';
import { readFileSync } from 'node:fs';

test('only the exact GBPUSDUSDT perpetual is the locked market', () => {
  assert.equal(isGbpUsdSymbol('GBPUSDUSDT'), true);
  for (const s of ['GBPUSD', 'gbpusd', 'GBPUSDT', 'GBPUSD.s', 'gbpusd.pro', 'EURUSD', 'EURGBP', 'GBPJPY', 'USDJPYUSDT', 'BTCUSDT', '', null, undefined]) {
    assert.equal(isGbpUsdSymbol(s), false, String(s));
  }
});

test('only the GBPUSD Multi-Timeframe Strategy may place an automated GBPUSDUSDT order', () => {
  assert.equal(gbpUsdStrategyRefusal({ symbol: 'GBPUSDUSDT', strategyId: FOREX_STRATEGY_ID }), null);
  for (const strategyId of ['FOREX:SCALP_EMA_MOMENTUM', 'FXBR:GBPUSD', 'DEPT:DAY:day_vector', 'bollinger_rsi_reversion', '']) {
    const r = gbpUsdStrategyRefusal({ symbol: 'GBPUSDUSDT', strategyId, agentExecution: true });
    assert.equal(r?.error, 'gbpusd_strategy_locked', strategyId);
    assert.match(r.message, new RegExp(GBPUSD_STRATEGY_NAME));
  }
  // Legacy spot, alias and CFD forms are not the locked perpetual; the instrument validator rejects them separately.
  for (const symbol of ['GBPUSD', 'GBPUSDT', 'GBPUSD.s']) {
    assert.equal(gbpUsdStrategyRefusal({ symbol, strategyId: 'FOREX:SCALP_EMA_MOMENTUM', agentExecution: true }), null);
  }
  assert.equal(gbpUsdStrategyRefusal({ symbol: 'GBPUSDUSDT', agentId: 'day_vector' })?.error, 'gbpusd_strategy_locked');
});
test('the lock never limits manual orders or other pairs', () => {
  const manual = { symbol: 'GBPUSDUSDT', side: 'LONG' };
  assert.equal(isAutomatedOrderIntent(manual), false);
  assert.equal(gbpUsdStrategyRefusal(manual), null);
  assert.equal(gbpUsdStrategyRefusal({ symbol: 'EURUSDUSDT', strategyId: 'FOREX:SCALP_EMA_MOMENTUM' }), null);
  assert.equal(gbpUsdStrategyRefusal({ symbol: 'USDJPY.s', strategyId: 'FXBR:USDJPY', agentExecution: true }), null);
});

test('the order route has one MTF decision validator and no duplicate veto architecture', () => {
  const orders = readFileSync(new URL('../functions/api/orders.js', import.meta.url), 'utf8');
  assert.ok(orders.indexOf('validateForexContractSession(body') > 0);
  assert.ok(orders.indexOf('validateForexContractSession(body') < orders.indexOf('validateOrder(body'));
  assert.match(orders, /const allowedSymbols = isCloseOnly[\\s\\S]*?\['GBPUSDUSDT'\]/);
  assert.doesNotMatch(orders, /selectedSymbols = await allowedSymbolsFor/);
  for (const legacyGate of ['gbpUsdStrategyRefusal(body)', 'validateAutomatedForexOrder(body', 'evaluateSessionSetup(', 'reviewOrderIntent(', 'marketIntelligence(']) {
    assert.equal(orders.includes(legacyGate), false, legacyGate);
  }
  const cfd = readFileSync(new URL('../functions/api/orders/forex-cfd.js', import.meta.url), 'utf8');
  assert.ok(cfd.includes('instrument_not_in_dedicated_perpetual_universe'));
});
