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
  for (const strategyId of ['FXBR:GBPUSD', 'DEPT:DAY:day_vector', 'bollinger_rsi_reversion', '']) {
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
  assert.match(orders, /const allowedSymbols = isCloseOnly \? \[\.\.\.TRADING_SYMBOLS\] : await allowedSymbolsFor\(env, auth\.uid\)/);
  assert.doesNotMatch(orders, /selectedSymbols = await allowedSymbolsFor/);
  for (const legacyGate of ['gbpUsdStrategyRefusal(body)', 'validateAutomatedForexOrder(body', 'evaluateSessionSetup(', 'reviewOrderIntent(', 'marketIntelligence(']) {
    assert.equal(orders.includes(legacyGate), false, legacyGate);
  }
  const cfd = readFileSync(new URL('../functions/api/orders/forex-cfd.js', import.meta.url), 'utf8');
  assert.ok(cfd.includes('instrument_not_in_dedicated_perpetual_universe'));
});

test('the scalper may open both directions beside the day trader', async () => {
  const { validateForexContractSession, FOREX_SCALP_STRATEGY_ID } = await import('../functions/_lib/forex-policy.js');
  for (const side of ['LONG', 'SHORT']) {
    for (const strategyId of [FOREX_STRATEGY_ID, FOREX_SCALP_STRATEGY_ID]) {
      assert.equal(validateForexContractSession({ symbol: 'GBPUSDUSDT', side, strategyId }).ok, true);
    }
  }
});

test('scalp verification asks for scalp evidence, not the day trader setup', async () => {
  const { signalStage, newRun } = await import('../functions/_lib/execution-verification.js');
  const run = newRun({ uid: 'u', clientOrderId: 'scalp-order-1', symbol: 'GBPUSDUSDT', side: 'SHORT', origin: 'test' });
  const body = { strategyId: 'FOREX:SCALP_EMA_MOMENTUM', sessionEvidence: { m5Trend: true, m1Pullback: true, m1Momentum: true } };
  const out = signalStage(run.stages, body, Date.now());
  assert.equal(JSON.stringify(out ?? run.stages).includes('did not report'), false);
});

test('only a confirmed one-way opposite position holds back an entry', async () => {
  const { oneWayConflict } = await import('../functions/api/orders.js');
  const env = { BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p' };
  const held = (posMode, holdSide) => async () => new Response(JSON.stringify({ code: '00000',
    data: [{ symbol: 'GBPUSDUSDT', posMode, holdSide, total: '1' }] }));
  const order = { symbol: 'GBPUSDUSDT', side: 'SHORT' };
  assert.equal(await oneWayConflict(order, env, held('one_way_mode', 'long')), true);
  assert.equal(await oneWayConflict(order, env, held('hedge_mode', 'long')), false);
  assert.equal(await oneWayConflict(order, env, held('one_way_mode', 'short')), false);
  assert.equal(await oneWayConflict(order, env, async () => { throw new Error('down'); }), false);
});
