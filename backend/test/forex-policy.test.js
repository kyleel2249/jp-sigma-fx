import test from 'node:test';
import assert from 'node:assert/strict';
import { FOREX_SPOT_PAIRS, FOREX_STRATEGY_ID, GOLD_STRATEGY_ID, GOLD_SCALP_STRATEGY_ID, isForexBitgetPerpetual, validateForexSpotIntent, validateForexContractSession, validateAutomatedForexOrder, isAutomatedOrderIntent, entryPolicy } from '../functions/_lib/forex-policy.js';
import { onRequestPost as forexCfdOrder } from '../functions/api/orders/forex-cfd.js';

test('economic calendar policy is advisory in every legacy entry mode', () => {
  assert.equal(entryPolicy({}), 'degraded');
  assert.equal(entryPolicy({ENTRY_POLICY:'degraded'}), 'degraded');
  assert.equal(entryPolicy({ENTRY_POLICY:'open'}), 'degraded');
  assert.equal(entryPolicy({ENTRY_POLICY:'strict'}), 'degraded');
});

test('spot Forex execution is disabled in perpetual-only mode', () => {
  assert.deepEqual(FOREX_SPOT_PAIRS, ['GBPUSD']);
  assert.ok(!FOREX_SPOT_PAIRS.includes('GBPUSDT'));
  assert.ok(!FOREX_SPOT_PAIRS.includes('XAUTUSDT'));
  assert.ok(!FOREX_SPOT_PAIRS.includes('BTCUSDT'));
});

test('Forex order intent requires fresh H4/H1/M5 confirmations and valid risk geometry', () => {
  const now = Date.now();
  const valid = {
    strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSD', side: 'LONG',
    capitalUsd: 100, leverage: 2, slPercent: 0.4, tpPercent: 0.8,
    sessionEvidence: { observedAtMs: now, h4Bias: 'LONG', h1Bias: 'LONG', h1CloseBreakout: true, m5Retest: true, m5Rejection: true, m5RejectionDirection: 'LONG' }
  };
  assert.equal(validateForexSpotIntent(valid, now).ok, false);
  assert.equal(validateForexSpotIntent({ ...valid, sessionEvidence: { ...valid.sessionEvidence, m5Rejection: false } }, now).ok, false);
  assert.equal(validateForexSpotIntent({ ...valid, sessionEvidence: { ...valid.sessionEvidence, observedAtMs: now - 61_000 } }, now).ok, false);
  assert.equal(validateForexSpotIntent({ ...valid, symbol: 'BTCUSDT' }, now).ok, false);
  assert.equal(validateForexSpotIntent({ ...valid, symbol: 'EURUSD' }, now).ok, false);
  assert.equal(validateForexSpotIntent({ ...valid, strategyId: 'FOREX:SCALP_EMA_MOMENTUM' }, now).ok, false);
  assert.equal(validateForexSpotIntent({ ...valid, tpPercent: 0.3 }, now).ok, false);
});


test('Bitget perpetual classifier accepts only GBPUSDUSDT', () => {
  assert.equal(isForexBitgetPerpetual('GBPUSDUSDT'), true);
  for (const symbol of ['GBPUSDT','EURUSDT','AUDUSDT','JPYUSDT','CHFUSDT','CADUSDT','NZDUSDT','SGDUSDT']) assert.equal(isForexBitgetPerpetual(symbol), false, symbol);
  for (const symbol of ['BTCUSDT','XAUTUSDT','SOLUSDT','SOPHUSDT','EURUSD']) assert.equal(isForexBitgetPerpetual(symbol), false, symbol);
});

test('backend MTF validator checks strategy identity and direction only', () => {
  const body = { strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', side: 'SHORT' };
  assert.equal(validateForexContractSession(body).ok, true);
  // Instrument identity and strategy family are bound at the server boundary.
  assert.equal(validateForexContractSession({ ...body, symbol: 'GBPUSDT' }).ok, false);
  assert.equal(validateForexContractSession({ ...body, symbol: 'EURUSDT' }).ok, false);
  assert.equal(validateForexContractSession({ ...body, strategyId: 'FOREX:SCALP' }).ok, false);
  assert.equal(validateForexContractSession({ ...body, side: 'BUY' }).ok, false);
  // Session labels and duplicated H4/H1/M5 evidence are not re-evaluated at the execution boundary.
  assert.equal(validateForexContractSession({ ...body, session: 'ASIA' }).ok, true);
  assert.equal(validateForexContractSession({ ...body, sessionEvidence: { m5Retest: false } }).ok, true);
});

test('the dedicated system rejects every Forex CFD before catalogue or account access', async () => {
  const env = { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: '*' };
  for (const symbol of ['GBPUSD.s', 'EURUSD.s', 'USDJPY.pro']) {
    const request = new Request('https://x/api/orders/forex-cfd', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestedMode: 'live', symbol, side: 'LONG', clientOrderId: 'test-order-1234' })
    });
    const response = await forexCfdOrder({ request, env });
    assert.equal(response.status, 403, symbol);
    assert.equal((await response.json()).error, 'instrument_not_in_dedicated_perpetual_universe');
  }
});

test('automated order boundary enforces only the dedicated pair and MTF identity', () => {
  const valid = { strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', session: 'LONDON', side: 'LONG' };
  assert.equal(validateAutomatedForexOrder(valid, 'LONDON').ok, true);
  for (const strategyId of ['FOREX:MTF_BREAK_RETEST', 'FOREX:SCALP_EMA_MOMENTUM']) {
    for (const side of ['LONG', 'SHORT']) {
      assert.equal(validateAutomatedForexOrder({ ...valid, strategyId, side }, 'LONDON').ok, true);
    }
  }
  assert.equal(validateAutomatedForexOrder({ ...valid, strategyId: 'FOREX:SCALP_EMA_MOMENTUM', side: 'BUY' }, 'LONDON').error, 'invalid_side');
  assert.equal(validateAutomatedForexOrder({ ...valid, strategyId: 'FOREX:UNKNOWN' }, 'LONDON').error, 'approved_instrument_strategy_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'EURUSDUSDT' }, 'NEW_YORK').error, 'approved_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'XAUTUSDT' }, 'LONDON').error, 'approved_perpetual_required');
  for (const strategyId of [GOLD_STRATEGY_ID, GOLD_SCALP_STRATEGY_ID]) {
    for (const side of ['LONG', 'SHORT']) assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'XAUUSDT', strategyId, side }, 'LONDON').ok, true);
  }
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'XAUUSDT', strategyId: FOREX_STRATEGY_ID }, 'LONDON').ok, false);
  assert.equal(validateForexContractSession({ symbol: 'XAUUSDT', strategyId: GOLD_STRATEGY_ID, side: 'LONG' }).ok, true);
  assert.equal(validateForexContractSession({ symbol: 'XAUUSDT', strategyId: FOREX_STRATEGY_ID, side: 'LONG' }).ok, false);
  assert.equal(validateAutomatedForexOrder({ ...valid, session: 'ASIA' }, 'ASIA').ok, true);
  assert.equal(validateAutomatedForexOrder({ ...valid, session: '' }, null).ok, true);
});

test('MTF execution boundary does not duplicate the strategy evidence decision', () => {
  const now = 1_700_000_000_000;
  const body = {
    strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', side: 'SHORT', session: 'LONDON',
    sessionEvidence: { setupType: 'forex_mtf_break_retest', observedAtMs: now, h4Bias: 'LONG', h1Bias: 'LONG', h1CloseBreakout: false, m5Retest: false, m5Rejection: false, m5RejectionDirection: 'LONG' }
  };
  assert.equal(validateForexContractSession(body, now).ok, true);
  assert.equal(validateForexContractSession(body, now, { open: true }).ok, true);
  assert.equal(validateForexContractSession({ ...body, session: 'ASIA' }, now).ok, true);
  assert.equal(validateForexContractSession({ ...body, sessionEvidence: { ...body.sessionEvidence, observedAtMs: now - 61_000 } }, now).ok, true);
  assert.equal(validateForexContractSession({ ...body, symbol: 'GBPUSD' }, now).ok, false);
  const spot = {
    strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSD', side: 'LONG', capitalUsd: 100, leverage: 2, tpPercent: 0.9, slPercent: 0.3,
    sessionEvidence: { observedAtMs: now, h4Bias: 'LONG', h1Bias: 'LONG', h1CloseBreakout: true, m5Retest: true, m5Rejection: false, m5RejectionDirection: 'LONG' }
  };
  assert.equal(validateForexSpotIntent(spot, now).ok, false);
  assert.equal(validateForexSpotIntent(spot, now, { open: true }).ok, false);
});

test('agent metadata cannot bypass automated-order classification by omitting strategyId', () => {
  for (const body of [
    { agentExecution: true }, { agentId: 'agent_atlas' }, { botId: 'forex_scalper' },
    { botName: 'Autonomous trader' }, { agent: 'day' }, { strategyId: 'strategy-x' }
  ]) assert.equal(isAutomatedOrderIntent(body), true);
  assert.equal(isAutomatedOrderIntent({ symbol: 'EURUSD', side: 'LONG' }), false);
});


test('Gold day trader and scalper may each execute either confirmed direction', () => {
  const cases = [
    [GOLD_STRATEGY_ID, 'SHORT'],
    [GOLD_STRATEGY_ID, 'LONG'],
    [GOLD_SCALP_STRATEGY_ID, 'LONG'],
    [GOLD_SCALP_STRATEGY_ID, 'SHORT'],
  ];
  for (const [strategyId, side] of cases) {
    const body = { symbol: 'XAUUSDT', strategyId, side };
    assert.equal(validateForexContractSession(body).ok, true, JSON.stringify(body));
    assert.equal(validateAutomatedForexOrder(body).ok, true, JSON.stringify(body));
  }
  for (const body of [
    { symbol: 'XAUUSDT', strategyId: 'FOREX:MTF_BREAK_RETEST', side: 'LONG' },
    { symbol: 'XAUUSDT', strategyId: GOLD_SCALP_STRATEGY_ID, side: 'BUY' },
    { symbol: 'XAUTUSDT', strategyId: GOLD_SCALP_STRATEGY_ID, side: 'LONG' },
  ]) {
    assert.equal(validateForexContractSession(body).ok, false, JSON.stringify(body));
    assert.equal(validateAutomatedForexOrder(body).ok, false, JSON.stringify(body));
  }
});
