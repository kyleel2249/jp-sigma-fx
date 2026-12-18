import { FX_CURRENCIES } from './bitget-cfd.js';

export const FOREX_STRATEGY_ID = 'FOREX:MTF_BREAK_RETEST';
/**
 * "degraded" (default): an unavailable calendar is logged but does not become a fabricated event or a blanket outage lock.
 * "strict" explicitly blocks when every calendar provider is unavailable; "open" is retained as a legacy alias for degraded.
 * Economic-event restrictions are OFF unless this is "strict": a high-impact release or an unavailable calendar is reported
 * (highImpactEventNear, blockingEvents) but never stops an entry. Instrument, session, quote, spread, exposure and risk checks block in every mode.
 * Live strategy promotion and order governance are enforced independently of this setting.
 * The strict code default avoids consuming another Cloudflare Worker variable under the 64-entry deployment limit.
 */
export const entryPolicy = (env = {}) => {
  const value = String(env.ENTRY_POLICY || 'degraded').trim().toLowerCase();
  return value === 'strict' ? 'strict' : value === 'open' ? 'degraded' : 'degraded';
};
/** True only under ENTRY_POLICY=strict: only then may economic events or an unavailable calendar stop an entry. */
export const eventBlockEnforced = (env = {}) => entryPolicy(env) === 'strict';
/** The always-tracked spot pairs. A spot intent may name any pair of two different currencies, as the data feed serves them. */
export const FOREX_SPOT_PAIRS = Object.freeze(['GBPUSD','EURUSD','AUDUSD','NZDUSD','USDJPY','USDCAD','USDCHF','GBPJPY','EURGBP','EURJPY','AUDCAD']);
const isSpotPair = (s) => /^[A-Z]{6}$/.test(s) && s.slice(0, 3) !== s.slice(3) && FX_CURRENCIES.has(s.slice(0, 3)) && FX_CURRENCIES.has(s.slice(3));
/** The GBP/USD family is reserved for the single H4/H1/M5 multi-timeframe breakout-retest strategy. */
export function isDedicatedGbpPair(symbol) {
  const value = String(symbol || '').trim().toUpperCase().split('.')[0];
  return value === 'GBPUSD' || value === 'GBPUSDT' || value === 'GBPUSDUSDT';
}

/** Identify autonomous-agent order intents even when a caller omits its strategy identifier. */
export function isAutomatedOrderIntent(body) {
  return body?.agentExecution === true || Boolean(body?.strategyId) ||
    [body?.agentId, body?.botId, body?.botName, body?.agent]
      .some((value) => String(value || '').trim().length > 0);
}

/** The only strategy that may trade GBP/USD. Every other strategy is disabled for GBPUSD, GBPUSDT and GBPUSDUSDT. */
export const GBPUSD_STRATEGY_NAME = 'GBPUSD Multi-Timeframe Strategy';
const GBPUSD_MARKETS = Object.freeze(['GBPUSD', 'GBPUSDT', 'GBPUSDUSDT']);
/** GBPUSD, GBPUSDT, GBPUSDUSDT and Bitget CFD forms such as "GBPUSD.s", in any case. */
export const isGbpUsdSymbol = (symbol) => GBPUSD_MARKETS.includes(String(symbol || '').trim().toUpperCase().split('.')[0]);
/**
 * GBP/USD strategy lock. Returns null when the order may continue, or { error, message } when an automated order for
 * GBP/USD does not carry the GBPUSD Multi-Timeframe Strategy id. Manual orders (no agent, bot or strategy) are never limited;
 * other pairs are never limited. The device applies the same rule in GbpUsdStrategyLock.kt.
 */
export function gbpUsdStrategyRefusal(body) {
  if (!isGbpUsdSymbol(body?.symbol) || !isAutomatedOrderIntent(body)) return null;
  if (body?.strategyId === FOREX_STRATEGY_ID) return null;
  return { error: 'gbpusd_strategy_locked',
    message: `GBPUSD and GBPUSDT trade only the ${GBPUSD_STRATEGY_NAME}; every other strategy is disabled for them.` };
}

/**
 * Hard server-side boundary for automated entries routed through the generic Bitget order API.
 * Manual orders are deliberately outside this policy. Forex CFD entries use the dedicated CFD route,
 * which independently validates its instrument catalogue and session evidence.
 * Every agent strategy may order: only the instrument and session limits below apply.
 */
/**
 * CFD pairs that are forced into every user's Scalp and Day selection. Empty: AUDCAD.s (Bitget account suffix is
 * case-sensitive) is an optional pair, selected or cleared per department like every other CFD pair.
 * The constant and helper are kept so existing callers keep working; a non-empty list would force those pairs back on.
 */
export const REQUIRED_FOREX_CFD_PAIRS = Object.freeze([]);
/** Returns the string entries of the list, de-duplicated, with any required pairs appended when missing; order is kept. */
export function withRequiredForexCfdPairs(list) {
  const base = Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  return [...new Set([...base, ...REQUIRED_FOREX_CFD_PAIRS])];
}
export function validateAutomatedForexOrder(body, currentSession) {
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  const session = String(body?.session || '').trim().toUpperCase();
  if (!isForexCurrencyPairContract(symbol) && !(symbol === 'GBPUSDT' && body?.strategyId === FOREX_STRATEGY_ID)) return { ok: false, error: 'automated_forex_instrument_required' };
  if (isDedicatedGbpPair(symbol) && body?.strategyId !== FOREX_STRATEGY_ID) return { ok: false, error: 'gbp_pair_mtf_strategy_required' };
  if (!['ASIA', 'LONDON', 'NEW_YORK'].includes(session)) return { ok: false, error: 'automated_session_not_allowed' };
  if (String(currentSession || '').toUpperCase() !== session) return { ok: false, error: 'automated_session_mismatch' };
  return { ok: true, symbol, session };
}

/**
 * Strategy-quality evidence a Forex order reports. Under the open entry policy a missing item is returned as an advisory
 * and does not refuse the order; under strict it refuses. Instrument, side, session, freshness and risk checks always refuse.
 */
// Direction, closed-candle breakout and retest rejection are entry-integrity requirements in every policy.
// OPEN relaxes profitability promotion only; it cannot turn missing or opposing evidence into permission to trade.
function splitEvidence(errors, _open) {
  return { errors, advisories: [] };
}

/** Pure server-side validation shared by the FX order endpoint and its tests. */
export function validateForexSpotIntent(body, now = Date.now(), { open = false } = {}) {
  const errors = [];
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  const side = String(body?.side || '').trim().toUpperCase();
  const e = body?.sessionEvidence && typeof body.sessionEvidence === 'object' ? body.sessionEvidence : {};
  if (body?.strategyId !== FOREX_STRATEGY_ID) errors.push('forex_strategy_required');
  if (!isSpotPair(symbol)) errors.push('unsupported_spot_fx_pair');
  if (symbol !== 'GBPUSD') errors.push('spot_pair_strategy_disabled');
  if (!['LONG','SHORT'].includes(side)) errors.push('invalid_side');
  const observed = Number(e.observedAtMs);
  if (!Number.isFinite(observed) || Math.abs(now - observed) > 60_000) errors.push('stale_session_evidence');
  if (e.h4Bias !== side) errors.push('h4_bias_mismatch');
  if (e.h1Bias !== side) errors.push('h1_bias_mismatch');
  if (e.h1CloseBreakout !== true) errors.push('h1_close_breakout_missing');
  if (e.m5Retest !== true) errors.push('m5_retest_missing');
  if (e.m5Rejection !== true || e.m5RejectionDirection !== side) errors.push('m5_rejection_direction_mismatch');
  if (['LONG','SHORT'].includes(String(e.m5Bias || '').toUpperCase()) &&
      e.m5Bias !== side && !(e.m5Retest === true && e.m5Rejection === true && e.m5RejectionDirection === side)) {
    errors.push('m5_pullback_without_matching_rejection');
  }
  const capital = Number(body?.capitalUsd), leverage = Number(body?.leverage);
  const tp = Number(body?.tpPercent), sl = Number(body?.slPercent);
  if (!(capital > 0 && Number.isFinite(capital))) errors.push('invalid_capital');
  if (!Number.isInteger(leverage) || leverage < 1) errors.push('invalid_leverage');
  if (!(sl > 0 && sl <= 2 && Number.isFinite(sl))) errors.push('invalid_structural_stop');
  if (!(tp >= sl * 1.5 && tp <= 10 && Number.isFinite(tp))) errors.push('invalid_target_reward_risk');
  const split = splitEvidence(errors, open);
  return { ok: split.errors.length === 0, errors: split.errors, advisories: split.advisories, symbol, side, capitalUsd: capital, leverage, tpPercent: tp, slPercent: sl };
}


/** The only Forex symbol that may use the existing Bitget contract order route. */
export const FOREX_FIAT_BASES = Object.freeze([
  'USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD','SGD','HKD','CNH','CNY',
  'TRY','MXN','ZAR','BRL','PLN','SEK','NOK','DKK','HUF','CZK','RON','THB'
]);

/** Strict six-letter fiat cross contract; a single fiat base quoted in USDT is not a forex pair. */
export function isForexCurrencyPairContract(symbol) {
  const value = String(symbol || '').trim().toUpperCase();
  if (!value.endsWith('USDT')) return false;
  const pair = value.slice(0, -4);
  return pair.length === 6 && pair.slice(0, 3) !== pair.slice(3) &&
    FOREX_FIAT_BASES.includes(pair.slice(0, 3)) && FOREX_FIAT_BASES.includes(pair.slice(3));
}

/** A candidate FX-linked USDT perpetual. The order route still verifies its active Bitget contract catalogue. */
export function isForexBitgetPerpetual(symbol) {
  const value = String(symbol || '').trim().toUpperCase();
  return value.endsWith('USDT') && (FOREX_FIAT_BASES.includes(value.slice(0, -4)) || isForexCurrencyPairContract(value));
}

/** Legacy export retained for callers that display the original GBPUSDT route. */
export const FOREX_BITGET_CONTRACTS = Object.freeze(['GBPUSDUSDT']);

export function validateForexContractSession(body, now = Date.now(), { open = false } = {}) {
  const errors = [];
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  const session = String(body?.session || '').trim().toUpperCase();
  const side = String(body?.side || '').trim().toUpperCase();
  const e = body?.sessionEvidence && typeof body.sessionEvidence === 'object' ? body.sessionEvidence : {};
  if (body?.strategyId !== FOREX_STRATEGY_ID) errors.push('forex_strategy_required');
  if (!isForexBitgetPerpetual(symbol)) errors.push('forex_contract_not_supported_by_bitget_route');
  if (!isDedicatedGbpPair(symbol)) errors.push('forex_pair_strategy_disabled');
  if (!['LONG','SHORT'].includes(side)) errors.push('invalid_side');
  if (!['ASIA','LONDON','NEW_YORK'].includes(session)) errors.push('forex_session_not_allowed');
  const observed = Number(e.observedAtMs);
  if (!Number.isFinite(observed) || Math.abs(now - observed) > 60_000) errors.push('stale_session_evidence');
  if (e.h4Bias !== side) errors.push('h4_bias_mismatch');
  if (e.h1Bias !== side) errors.push('h1_bias_mismatch');
  if (e.h1CloseBreakout !== true) errors.push('h1_close_breakout_missing');
  if (e.m5Retest !== true) errors.push('m5_retest_missing');
  if (e.m5Rejection !== true || e.m5RejectionDirection !== side) errors.push('m5_rejection_direction_mismatch');
  if (['LONG','SHORT'].includes(String(e.m5Bias || '').toUpperCase()) &&
      e.m5Bias !== side && !(e.m5Retest === true && e.m5Rejection === true && e.m5RejectionDirection === side)) {
    errors.push('m5_pullback_without_matching_rejection');
  }
  const split = splitEvidence(errors, open);
  return { ok: split.errors.length === 0, errors: split.errors, advisories: split.advisories, symbol, side, session };
}
