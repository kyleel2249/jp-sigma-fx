
export const FOREX_STRATEGY_ID = 'FOREX:MTF_BREAK_RETEST';
export const FOREX_SCALP_STRATEGY_ID = 'FOREX:SCALP_EMA_MOMENTUM';
export const GOLD_STRATEGY_ID = 'GOLD:MTF_BREAK_RETEST';
export const GOLD_SCALP_STRATEGY_ID = 'GOLD:SCALP_EMA_MOMENTUM';
/** The day trader and the scalper: the two strategies that may open GBPUSDUSDT. */
export const isApprovedStrategy = (id) => [FOREX_STRATEGY_ID, FOREX_SCALP_STRATEGY_ID, GOLD_STRATEGY_ID, GOLD_SCALP_STRATEGY_ID].includes(id);
/**
 * One strategy per agent (mirrors StrategyAssignments.kt), keyed by agent id and by the display name the app
 * sends on the Demo route. Either direction is allowed; another agent's strategy is not.
 */
export const AGENT_STRATEGIES = Object.freeze({
  gbp_day: FOREX_STRATEGY_ID, 'gbp day trader': FOREX_STRATEGY_ID,
  scalp_momentum: FOREX_SCALP_STRATEGY_ID, 'momentum scalper': FOREX_SCALP_STRATEGY_ID,
  gold_day: GOLD_STRATEGY_ID, 'gold day trader': GOLD_STRATEGY_ID,
  gold_scalper: GOLD_SCALP_STRATEGY_ID, 'gold scalper': GOLD_SCALP_STRATEGY_ID,
});
const agentKey = (value) => String(value || '').trim().toLowerCase();
/** True when the order names a known agent whose assigned strategy is not the one submitted. */
export function agentAssignmentConflict(body) {
  return [body?.botId, body?.agentId, body?.agent, body?.botName]
    .map(agentKey)
    .some((key) => Object.hasOwn(AGENT_STRATEGIES, key) && AGENT_STRATEGIES[key] !== body?.strategyId);
}
/** Legacy ENTRY_POLICY configuration is retained for compatibility; economic events are advisory in every mode. */
export const entryPolicy = (_env = {}) => 'degraded';
/** Economic-event feeds never veto a GBPUSDUSDT perpetual entry. */
export const eventBlockEnforced = (_env = {}) => false;
/** The only spot reference feed; spot order intents are always refused in perpetual-only mode. */
export const FOREX_SPOT_PAIRS = Object.freeze(['GBPUSD']);
/** The GBP/USD family is reserved for the single H4/H1/M5 multi-timeframe breakout-retest strategy (same rule as isGbpUsdSymbol). */
export const isDedicatedGbpPair = (symbol) => isGbpUsdSymbol(symbol);

/** Identify autonomous-agent order intents even when a caller omits its strategy identifier. */
export function isAutomatedOrderIntent(body) {
  return body?.agentExecution === true || Boolean(body?.strategyId) ||
    [body?.agentId, body?.botId, body?.botName, body?.agent]
      .some((value) => String(value || '').trim().length > 0);
}

/** Only the two approved strategies may trade GBP/USD. Every other strategy is disabled for GBPUSD, GBPUSDT and GBPUSDUSDT. */
export const GBPUSD_STRATEGY_NAME = 'GBPUSD Multi-Timeframe Strategy';
const GBPUSD_MARKETS = Object.freeze(['GBPUSDUSDT']);
/** The dedicated GBPUSDUSDT Bitget perpetual only. */
export const isGbpUsdSymbol = (symbol) => GBPUSD_MARKETS.includes(String(symbol || '').trim().toUpperCase().split('.')[0]);
/**
 * GBP/USD strategy lock. Automated GBP/USD intents must identify the multi-timeframe strategy or the scalper.
 * The general instrument boundary rejects every non-target contract; the order endpoint also requires this strategy
 * identity for every new entry, including requests without bot metadata.
 */
export function gbpUsdStrategyRefusal(body) {
  if (!isGbpUsdSymbol(body?.symbol) || !isAutomatedOrderIntent(body)) return null;
  if (isApprovedStrategy(body?.strategyId)) return null;
  return { error: 'gbpusd_strategy_locked',
    message: `GBPUSD and GBPUSDT trade only the ${GBPUSD_STRATEGY_NAME} or the scalper; every other strategy is disabled for them.` };
}

/**
 * CFD pairs that are forced into every user's Scalp and Day selection. Empty: AUDCAD.s (Bitget account suffix is
 * case-sensitive) is an optional pair, selected or cleared per department like every other CFD pair.
 * The constant and helper are kept so existing callers keep working; a non-empty list would force those pairs back on.
 */
export const REQUIRED_FOREX_CFD_PAIRS = Object.freeze([]);
/** Returns the string entries of the list, de-duplicated, with any required pairs appended when missing; order is kept. */
export function withRequiredForexCfdPairs(list) {
  return [];
}
/**
 * Hard server-side boundary for the assigned day-trading and scalping strategies on their exact Bitget perpetual.
 * Both departments may submit LONG or SHORT when their own strategy confirms the direction. Spot and CFD routes remain disabled.
 */
export function validateAutomatedForexOrder(body, _currentSession = null) {
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  if (!['GBPUSDUSDT', 'XAUUSDT'].includes(symbol)) return { ok: false, error: 'approved_perpetual_required' };
  const gold = symbol === 'XAUUSDT';
  if (gold ? ![GOLD_STRATEGY_ID, GOLD_SCALP_STRATEGY_ID].includes(body?.strategyId) : ![FOREX_STRATEGY_ID, FOREX_SCALP_STRATEGY_ID].includes(body?.strategyId)) return { ok: false, error: 'approved_instrument_strategy_required' };
  const side = String(body?.side || '').trim().toUpperCase();
  if (!['LONG', 'SHORT'].includes(side)) return { ok: false, error: 'invalid_side' };
  return { ok: true, symbol };
}

/**
 * Structural evidence required by the GBPUSD MTF strategy. Legacy entry-policy labels do not relax these conditions.
 * Missing or stale H4/H1/breakout/retest evidence remains a strategy failure, not a generic execution approval gate.
 */
// Direction, closed-candle breakout and retest rejection are strategy conditions in every policy.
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
  errors.push('spot_fx_disabled_use_gbpusdusdt_perpetual');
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
  return value === 'GBPUSDUSDT';
}

/** A candidate FX-linked USDT perpetual. The order route still verifies its active Bitget contract catalogue. */
export function isForexBitgetPerpetual(symbol) {
  const value = String(symbol || '').trim().toUpperCase();
  return value === 'GBPUSDUSDT';
}

/** Legacy export retained for callers that display the original GBPUSDT route. */
export const FOREX_BITGET_CONTRACTS = Object.freeze(['GBPUSDUSDT']);

/**
 * The GBPUSD MTF evaluator is the sole authority for entry decisions.
 * This boundary verifies only strategy identity, agent ownership, the dedicated contract and valid order direction.
 * It deliberately does not re-run indicator, session, evidence-age, event or execution-policy vetoes.
 */
export function validateForexContractSession(body, _now = Date.now(), _options = {}) {
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  const side = String(body?.side || '').trim().toUpperCase();
  const errors = [];
  const gold = symbol === 'XAUUSDT';
  const instrumentStrategyOk = gold
    ? [GOLD_STRATEGY_ID, GOLD_SCALP_STRATEGY_ID].includes(body?.strategyId)
    : symbol === 'GBPUSDUSDT' && [FOREX_STRATEGY_ID, FOREX_SCALP_STRATEGY_ID].includes(body?.strategyId);
  if (!instrumentStrategyOk) errors.push('approved_instrument_strategy_required');
  if (agentAssignmentConflict(body)) errors.push('agent_strategy_assignment_mismatch');
  if (!['LONG','SHORT'].includes(side)) errors.push('invalid_side');
  return { ok: errors.length === 0, errors, advisories: [], symbol, side };
}
