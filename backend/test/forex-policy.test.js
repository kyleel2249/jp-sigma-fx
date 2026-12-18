import test from 'node:test';
import assert from 'node:assert/strict';
import { FOREX_SPOT_PAIRS, FOREX_STRATEGY_ID, isForexBitgetPerpetual, validateForexSpotIntent, validateForexContractSession, validateAutomatedForexOrder, isAutomatedOrderIntent, entryPolicy } from '../functions/_lib/forex-policy.js';
import { validForexCfdSessionEvidence } from '../functions/api/orders/forex-cfd.js';

test('calendar outage defaults to degraded mode; strict remains an explicit owner setting', () => {
  assert.equal(entryPolicy({}), 'degraded');
  assert.equal(entryPolicy({ENTRY_POLICY:'degraded'}), 'degraded');
  assert.equal(entryPolicy({ENTRY_POLICY:'open'}), 'degraded');
  assert.equal(entryPolicy({ENTRY_POLICY:'strict'}), 'strict');
});

test('spot Forex execution is disabled in perpetual-only mode', () => {
  assert.ok(FOREX_SPOT_PAIRS.includes('GBPUSD'));
  assert.ok(FOREX_SPOT_PAIRS.includes('EURUSD'));
  for (const pair of ['AUDCAD','EURGBP','EURJPY']) assert.ok(FOREX_SPOT_PAIRS.includes(pair), pair);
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

test('GBPUSDT Bitget contract path requires fresh session evidence', () => {
  const now = Date.now();
  const body = {
    strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', side: 'SHORT', session: 'LONDON',
    sessionEvidence: { observedAtMs: now, h4Bias: 'SHORT', h1Bias: 'SHORT', h1CloseBreakout: true, m5Retest: true, m5Rejection: true, m5RejectionDirection: 'SHORT' }
  };
  assert.equal(validateForexContractSession(body, now).ok, true);
  assert.equal(validateForexContractSession({ ...body, symbol: 'GBPUSDT' }, now).ok, false);
  assert.equal(validateForexContractSession({ ...body, symbol: 'EURUSDT' }, now).ok, false);
  assert.equal(validateForexContractSession({ ...body, session: 'ASIA' }, now).ok, false);
  assert.equal(validateForexContractSession({ ...body, session: '' }, now).ok, false);
  assert.equal(validateForexContractSession({ ...body, symbol: 'GBPUSD' }, now).ok, false);
  assert.equal(validateForexContractSession({ ...body, sessionEvidence: { ...body.sessionEvidence, m5Retest: false } }, now).ok, false);
});

test('GBPUSD CFD orders reject every strategy except the MTF day strategy', () => {
  const now = Date.now();
  const mtf = {
    symbol: 'GBPUSD.s', strategyId: FOREX_STRATEGY_ID, session: 'LONDON',
    sessionEvidence: { observedAtMs: now, setupType: 'forex_mtf_break_retest',
      h4Bias: 'LONG', h1Bias: 'LONG', h1CloseBreakout: true,
      m5Retest: true, m5Rejection: true, m5RejectionDirection: 'LONG' }
  };
  assert.equal(validForexCfdSessionEvidence(mtf, 'LONG', 'LONDON', now), true);
  const scalp = { ...mtf, strategyId: 'FOREX:SCALP_EMA_MOMENTUM',
    sessionEvidence: { observedAtMs: now, h1Bias: 'LONG', m1Pullback: true, m1Momentum: true, rsiConfirmed: true } };
  assert.equal(validForexCfdSessionEvidence(scalp, 'LONG', 'LONDON', now), false);
  assert.equal(validForexCfdSessionEvidence({ ...scalp, symbol: 'EURUSD.s' }, 'LONG', 'LONDON', now), true);
});

test('automated generic order policy allows only FX contracts in the matching session', () => {
  const valid = { strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', session: 'LONDON' };
  assert.equal(validateAutomatedForexOrder(valid, 'LONDON').ok, true);
  assert.equal(validateAutomatedForexOrder({ ...valid, strategyId: 'FOREX:SCALP_EMA_MOMENTUM' }, 'LONDON').error, 'gbp_pair_mtf_strategy_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'EURUSDUSDT', session: 'NEW_YORK' }, 'NEW_YORK').error, 'dedicated_gbpusdusdt_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'XAUTUSDT' }, 'LONDON').error, 'dedicated_gbpusdusdt_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'GBPUSDT', strategyId: 'FOREX:SCALP_EMA_MOMENTUM' }, 'LONDON').error, 'dedicated_gbpusdusdt_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'GBPUSDT' }, 'LONDON').error, 'dedicated_gbpusdusdt_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, symbol: 'SOLUSDT' }, 'LONDON').error, 'dedicated_gbpusdusdt_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, strategyId: 'fx-break-retest', symbol: 'XAUTUSDT' }, 'LONDON').error, 'dedicated_gbpusdusdt_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...valid, session: 'ASIA' }, 'ASIA').error, 'automated_session_not_allowed');
  assert.equal(validateAutomatedForexOrder(valid, null).error, 'automated_session_mismatch');
  assert.equal(validateAutomatedForexOrder(valid, 'NEW_YORK').error, 'automated_session_mismatch');
});

test('other agent strategies and instruments cannot bypass the dedicated pair policy', () => {
  const body = { strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', session: 'LONDON' };
  assert.equal(validateAutomatedForexOrder(body, 'LONDON').ok, true);
  assert.equal(validateAutomatedForexOrder({ ...body, strategyId: 'DEPT:SCALPING:bot:tag' }, 'LONDON').error, 'gbp_pair_mtf_strategy_required');
  assert.equal(validateAutomatedForexOrder({ ...body, strategyId: undefined, agentId: 'any' }, 'LONDON').error, 'gbp_pair_mtf_strategy_required');
  assert.equal(validateAutomatedForexOrder({ ...body, symbol: 'XAUTUSDT' }, 'LONDON').error, 'dedicated_gbpusdusdt_perpetual_required');
  assert.equal(validateAutomatedForexOrder({ ...body, session: 'ASIA' }, 'ASIA').error, 'automated_session_not_allowed');
  assert.equal(validateAutomatedForexOrder({ ...body, session: '' }, 'ASIA').error, 'automated_session_not_allowed');
  assert.equal(validateAutomatedForexOrder(body, 'NEW_YORK').error, 'automated_session_mismatch');
});

test('open entry policy turns missing strategy evidence into advisories; strict refuses; protections always refuse', () => {
  const now = 1_700_000_000_000;
  const body = {
    strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSDUSDT', side: 'SHORT', session: 'LONDON',
    sessionEvidence: { observedAtMs: now, h4Bias: 'LONG', h1Bias: 'LONG', h1CloseBreakout: false, m5Retest: false, m5Rejection: false, m5RejectionDirection: 'LONG' }
  };
  assert.equal(validateForexContractSession(body, now).ok, false);
  const open = validateForexContractSession(body, now, { open: true });
  assert.equal(open.ok, false);
  assert.ok(open.errors.includes('h4_bias_mismatch'));
  assert.ok(open.errors.includes('h1_bias_mismatch'));
  assert.ok(open.errors.includes('h1_close_breakout_missing'));
  assert.ok(open.errors.includes('m5_rejection_direction_mismatch'));
  assert.equal(validateForexContractSession({ ...body, session: 'ASIA' }, now, { open: true }).ok, false);
  assert.equal(validateForexContractSession({ ...body, symbol: 'GBPUSD' }, now, { open: true }).ok, false);
  assert.equal(validateForexContractSession({ ...body, sessionEvidence: { ...body.sessionEvidence, observedAtMs: now - 61_000 } }, now, { open: true }).ok, false);
  const spot = {
    strategyId: FOREX_STRATEGY_ID, symbol: 'GBPUSD', side: 'LONG', capitalUsd: 100, leverage: 2, tpPercent: 0.9, slPercent: 0.3,
    sessionEvidence: { observedAtMs: now, h4Bias: 'LONG', h1Bias: 'LONG', h1CloseBreakout: true, m5Retest: true, m5Rejection: false, m5RejectionDirection: 'LONG' }
  };
  assert.equal(validateForexSpotIntent(spot, now).ok, false);
  assert.equal(validateForexSpotIntent(spot, now, { open: true }).ok, false);
  assert.equal(validateForexSpotIntent({ ...spot, tpPercent: 0.3 }, now, { open: true }).ok, false);
});

test('agent metadata cannot bypass automated-order classification by omitting strategyId', () => {
  for (const body of [
    { agentExecution: true }, { agentId: 'agent_atlas' }, { botId: 'forex_scalper' },
    { botName: 'Autonomous trader' }, { agent: 'day' }, { strategyId: 'strategy-x' }
  ]) assert.equal(isAutomatedOrderIntent(body), true);
  assert.equal(isAutomatedOrderIntent({ symbol: 'EURUSD', side: 'LONG' }), false);
});
