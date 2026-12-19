import test from 'node:test';
import assert from 'node:assert/strict';
import { FOREX_STRATEGY_ID, GBPUSD_STRATEGY_NAME, isGbpUsdSymbol, gbpUsdStrategyRefusal, isAutomatedOrderIntent } from '../functions/_lib/forex-policy.js';
import { readFileSync } from 'node:fs';

test('GBPUSD, GBPUSDT, GBPUSDUSDT and CFD suffix forms are the same locked market', () => {
  for (const s of ['GBPUSD', 'gbpusd', 'GBPUSDT', 'GBPUSDUSDT', 'GBPUSD.s', 'gbpusd.pro', ' GBPUSDUSDT ']) assert.equal(isGbpUsdSymbol(s), true, s);
  for (const s of ['EURUSD', 'EURGBP', 'GBPJPY', 'USDJPYUSDT', 'BTCUSDT', '', null, undefined]) assert.equal(isGbpUsdSymbol(s), false, String(s));
});

test('only the GBPUSD Multi-Timeframe Strategy may place an automated GBPUSD order', () => {
  assert.equal(gbpUsdStrategyRefusal({ symbol: 'GBPUSDUSDT', strategyId: FOREX_STRATEGY_ID }), null);
  assert.equal(gbpUsdStrategyRefusal({ symbol: 'GBPUSD.s', strategyId: FOREX_STRATEGY_ID, agentExecution: true }), null);
  for (const strategyId of ['FOREX:SCALP_EMA_MOMENTUM', 'FXBR:GBPUSD', 'DEPT:DAY:day_vector', 'bollinger_rsi_reversion', '']) {
    for (const symbol of ['GBPUSD', 'GBPUSDT', 'GBPUSDUSDT', 'GBPUSD.s']) {
      const r = gbpUsdStrategyRefusal({ symbol, strategyId, agentExecution: true });
      assert.equal(r?.error, 'gbpusd_strategy_locked', `${symbol} ${strategyId}`);
      assert.match(r.message, new RegExp(GBPUSD_STRATEGY_NAME));
    }
  }
  // An agent order that names no strategy is still automated and is refused.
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
  for (const legacyGate of ['gbpUsdStrategyRefusal(body)', 'validateAutomatedForexOrder(body', 'evaluateSessionSetup(', 'reviewOrderIntent(', 'marketIntelligence(']) {
    assert.equal(orders.includes(legacyGate), false, legacyGate);
  }
  const cfd = readFileSync(new URL('../functions/api/orders/forex-cfd.js', import.meta.url), 'utf8');
  assert.ok(cfd.includes('instrument_not_in_dedicated_perpetual_universe'));
});
