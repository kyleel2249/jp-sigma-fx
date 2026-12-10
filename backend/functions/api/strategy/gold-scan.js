import { DEMO_GOLD_AGENTS, GOLD_AGENTS, evaluateGoldBreakoutRetest, crossSeries, goldDependencies } from '../../_lib/gold-breakout-retest.js';
import { validateCandles, closedCandles, newestBarsAligned } from '../../_lib/feed-validation.js';
import { getFxCandles } from '../../_lib/fx-feed.js';
import { cooldown, recordFailure, recordSuccess, shouldReport } from '../../_lib/feed-breaker.js';
import { normalizeBitgetKlines } from '../../_lib/exchanges.js';
import { limitsFromEnv, riskPolicyFromEnv, validateOrder, validatePortfolioExposure } from '../../_lib/risk.js';
import { fetchLivePositions, placeBitgetLiveOrder, resolveBitgetBaseUrl, resolveExecution, liveTradingUids } from '../orders.js';
import { ledgerBound, recordIntent, recordOutcome } from '../../_lib/ledger.js';
import { executeDemoOrder, markDemoPositions, markAllDemoPositions } from '../../_lib/demo-execution.js';
import { bitgetFetch as boundedFetch } from '../../_lib/bitget-net.js';
import { allowedSymbolsFor, isTradableSymbol } from '../../_lib/trading-universe.js';
import { log } from '../../_lib/http.js';
import { bitgetFetch } from '../../_lib/bitget.js';
import { weekendResearchWindow } from '../../_lib/trading-calendar.js';
import { loadRankings, strategyEligibility } from '../../_lib/strategy-rankings.js';

// Bounded Bitget requests (timeout, GET-only retries). POSTs are never retried: an ambiguous order is reconciled, not resent.
const fetch = (url, init) => boundedFetch(url, init);

/** GOLD_AUTO_EXECUTE is ON unless explicitly set to the literal "false". */
const goldAutoExecute = (env) => String(env?.GOLD_AUTO_EXECUTE ?? 'true').trim().toLowerCase() !== 'false';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function dbReady(env) {
  return env?.LEDGER_DB && typeof env.LEDGER_DB.prepare === 'function';
}
async function loadState(db, agentId) {
  const row = await db.prepare('SELECT state_json FROM strategy_state WHERE agent_id = ?1').bind(agentId).first();
  if (!row?.state_json) return {};
  try { return JSON.parse(row.state_json); } catch { return {}; }
}
async function saveState(db, agentId, symbol, state, scanAt, candleAt) {
  await db.prepare(`INSERT INTO strategy_state (agent_id, symbol, state_json, last_scan_at, last_candle_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?4)
    ON CONFLICT(agent_id) DO UPDATE SET symbol=excluded.symbol, state_json=excluded.state_json,
      last_scan_at=excluded.last_scan_at, last_candle_at=excluded.last_candle_at, updated_at=excluded.updated_at`)
    .bind(agentId, symbol, JSON.stringify(state || {}), scanAt, candleAt || null).run();
}
async function fetchBars(env, base, symbol, granularity, limit, now = Date.now()) {
  const url = `${base}/api/v2/mix/market/candles?symbol=${encodeURIComponent(symbol)}&productType=USDT-FUTURES&granularity=${granularity}&limit=${limit}`;
  const response = await bitgetFetch(env, fetch)(url);
  if (!response.ok) throw new Error('market_data_unavailable');
  const payload = await response.json();
  const bars = normalizeBitgetKlines(payload);
  if (!bars?.length) throw new Error('invalid_market_data');
  const interval = granularity === '15m' ? '15m' : '1h';
  return closedCandles(bars, interval, now);
}

/** Validates a feed before any agent may use it. Throws a short reason code. */
function requireValid(bars, interval, minBars, now) {
  const verdict = validateCandles(bars, { interval, minBars, now });
  if (!verdict.ok) throw new Error(verdict.reason === 'insufficient_history' ? 'insufficient_completed_market_history' : `feed_rejected:${verdict.reason}`);
  return bars;
}

/** The currency or spot-gold rate leg, from the approved provider chain. */
async function fxBars(env, pair, interval, now) {
  const result = await getFxCandles(env, pair, interval, { now });
  if (!result.ok) { const e = new Error('fx_data_unavailable'); e.feed = { pair, interval, attempts: result.attempts }; throw e; }
  return result.candles;
}
async function updateExecution(db, signalKey, status, details = {}) {
  await db.prepare(`UPDATE strategy_signals SET execution_status=?1, execution_error=?2,
    exchange_order_id=?3, client_order_id=COALESCE(?4, client_order_id)
    WHERE signal_key=?5`)
    .bind(status, details.error || null, details.exchangeOrderId || null, details.clientOrderId || null, signalKey).run();
}

/**
 * Automated execution is an explicit, separately gated feature. It uses the existing live-order
 * adapter and risk checks; missing configuration or any uncertain state fails closed.
 */
async function executeGoldSignal(env, db, result, agent, candleAt, signalKey) {
  // Gold remains observable for research and position management, but is no longer an auto-entry asset.
  // This scheduler bypasses the generic order API, so enforce the forex-only policy here as well.
  await updateExecution(db, signalKey, 'signal_only', { error: 'non_forex_auto_trading_disabled' });
  return { status: 'signal_only', reason: 'forex_only_auto_trading_policy' };

  // Demo runs the same Gold signal and live Bitget public-market-data requests, but fills only
  // in the isolated simulated exchange. No live credentials, UID allowlist or approvals are required.
  if (String(env.TRADING_MODE || '').toLowerCase() === 'demo') {
    if (!goldAutoExecute(env)) return { status:'signal_only', reason:'auto_execution_explicitly_disabled' };
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL || 'https://api.bitget.com');
    if (!endpoint.ok) { await updateExecution(db,signalKey,'rejected',{error:endpoint.error}); return {status:'rejected',reason:endpoint.error}; }
    const tickerResponse = await bitgetFetch(env, fetch)(`${endpoint.base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${agent.contract}`);
    const tickerData = await tickerResponse.json().catch(()=>null);
    const price = Number((Array.isArray(tickerData?.data)?tickerData.data[0]:tickerData?.data)?.lastPr);
    if (!tickerResponse.ok || tickerData?.code !== '00000' || !(price>0)) {
      await updateExecution(db,signalKey,'rejected',{error:'bitget_ticker_unavailable'});
      return {status:'rejected',reason:'bitget_ticker_unavailable'};
    }
    const marked = await markDemoPositions(env,agent.contract,price);
    const capitalConfigured = Number(env.GOLD_AUTO_CAPITAL_USD || 10);
    const leverage = Number(env.GOLD_AUTO_LEVERAGE || 1);
    const maxRiskUsd = Number(env.GOLD_AUTO_MAX_RISK_USD || 1);
    if (!(capitalConfigured>=1) || !Number.isInteger(leverage) || leverage<1 || !(maxRiskUsd>0)) {
      await updateExecution(db,signalKey,'rejected',{error:'gold_auto_risk_configuration_invalid'});
      return {status:'rejected',reason:'gold_auto_risk_configuration_invalid'};
    }
    const isLong = result.decision === 'BUY';
    if (!(isLong ? result.stopLoss<price && result.takeProfit>price : result.stopLoss>price && result.takeProfit<price)) {
      await updateExecution(db,signalKey,'rejected',{error:'signal_exits_no_longer_valid_at_market_price'});
      return {status:'rejected',reason:'signal_exits_no_longer_valid_at_market_price'};
    }
    const slPercent = Math.abs(price-result.stopLoss)/price*100;
    const tpPercent = Math.abs(result.takeProfit-price)/price*100;
    const riskFraction = leverage*slPercent/100;
    const capitalUsd = Math.min(capitalConfigured,maxRiskUsd/riskFraction);
    const clientOrderId = `gold-${agent.contract}-${candleAt}-${result.decision}`;
    const candidate = {clientOrderId,symbol:agent.contract,exchange:'bitget',side:isLong?'LONG':'SHORT',
      capitalUsd,leverage,tpPercent,slPercent,strategyId:'gold-breakout-retest'};
    const demoLimits = {...limitsFromEnv(env),maxCapitalUsd:1e9,maxLeverage:125,maxSlPercent:100,
      maxOrderNotionalUsd:1e9,minRewardToRisk:0,allowedSymbols:[agent.contract]};
    const validation = validateOrder(candidate,demoLimits);
    if (!validation.ok) {
      await updateExecution(db,signalKey,'rejected',{error:validation.errors.join('; ')});
      return {status:'rejected',reason:validation.errors.join('; ')};
    }
    const claim = await db.prepare(`UPDATE strategy_signals SET execution_status='submitting',client_order_id=?1
      WHERE signal_key=?2 AND execution_status='pending'`).bind(clientOrderId,signalKey).run();
    if (Number(claim?.meta?.changes||0)!==1) return {status:'not_claimed',reason:'signal_already_claimed_or_processed'};
    const placed = await executeDemoOrder(env,validation.order,price,{uid:'demo-gold-scheduler',source:'gold-scheduler',
      agentId:agent.id,strategyId:'gold-breakout-retest',session:'ALL_SESSIONS',
      strategyApproval:'observed_not_required',strategyValidation:'observational_only',
      portfolioRiskObservations:{status:'observed_not_blocking'},now:Date.now()});
    if (!placed.ok) {
      await updateExecution(db,signalKey,'rejected',{error:placed.error,clientOrderId});
      return {status:'rejected',reason:placed.error};
    }
    await updateExecution(db,signalKey,'simulated',{exchangeOrderId:placed.orderId? `demo-${placed.orderId}`:'demo-duplicate',clientOrderId});
    return {status:'simulated',simulatedOrderId:placed.orderId,entryPrice:placed.entryPrice,
      stopLossPrice:placed.stopLossPrice,takeProfitPrice:placed.takeProfitPrice,markedPositions:marked?.marked||0};
  }
  const uid = String(env.GOLD_AUTOTRADE_UID || '').trim();
  const liveAllowed = liveTradingUids(env);
  if (!goldAutoExecute(env)) return { status: 'signal_only', reason: 'auto_execution_explicitly_disabled' };
  if (env.TRADING_MODE !== 'live' || env.LIVE_TRADING_ENABLED !== 'true') {
    await updateExecution(db, signalKey, 'rejected', { error: 'live_mode_not_enabled' });
    return { status: 'rejected', reason: 'live_mode_not_enabled' };
  }
  if (!uid || (!liveAllowed.includes('*') && !liveAllowed.includes(uid))) {
    await updateExecution(db, signalKey, 'rejected', { error: 'gold_autotrade_uid_not_live_authorized' });
    return { status: 'rejected', reason: 'gold_autotrade_uid_not_live_authorized' };
  }
  if (!ledgerBound(env) || !env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) {
    await updateExecution(db, signalKey, 'rejected', { error: 'live_order_ledger_or_bitget_credentials_unavailable' });
    return { status: 'rejected', reason: 'live_order_ledger_or_bitget_credentials_unavailable' };
  }
  const capitalConfigured = Number(env.GOLD_AUTO_CAPITAL_USD);
  const leverage = Number(env.GOLD_AUTO_LEVERAGE);
  const maxRiskUsd = Number(env.GOLD_AUTO_MAX_RISK_USD);
  if (!(capitalConfigured >= 1) || !Number.isInteger(leverage) || leverage < 1 ||
      !(maxRiskUsd > 0) || !Number.isFinite(capitalConfigured + leverage + maxRiskUsd)) {
    await updateExecution(db, signalKey, 'rejected', { error: 'gold_auto_risk_configuration_invalid' });
    return { status: 'rejected', reason: 'gold_auto_risk_configuration_invalid' };
  }
  const decision = resolveExecution(env, 'live', uid);
  if (decision.denied) {
    await updateExecution(db, signalKey, 'rejected', { error: decision.denied });
    return { status: 'rejected', reason: decision.denied };
  }

  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) {
    await updateExecution(db, signalKey, 'rejected', { error: endpoint.error });
    return { status: 'rejected', reason: endpoint.error };
  }
  const tickerResponse = await bitgetFetch(env, fetch)(`${endpoint.base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${agent.contract}`);
  const tickerData = await tickerResponse.json().catch(() => null);
  const price = Number((Array.isArray(tickerData?.data) ? tickerData.data[0] : tickerData?.data)?.lastPr);
  if (!tickerResponse.ok || tickerData?.code !== '00000' || !(price > 0)) {
    await updateExecution(db, signalKey, 'rejected', { error: 'bitget_ticker_unavailable' });
    return { status: 'rejected', reason: 'bitget_ticker_unavailable' };
  }
  const driftLimit = Number(env.GOLD_MAX_ENTRY_DRIFT_ATR || 0.25);
  if (!(driftLimit > 0) || Math.abs(price - result.entry) > result.atr * driftLimit) {
    await updateExecution(db, signalKey, 'rejected', { error: 'entry_price_moved_beyond_signal_tolerance' });
    return { status: 'rejected', reason: 'entry_price_moved_beyond_signal_tolerance' };
  }
  const isLong = result.decision === 'BUY';
  if (!(isLong ? result.stopLoss < price && result.takeProfit > price
    : result.stopLoss > price && result.takeProfit < price)) {
    await updateExecution(db, signalKey, 'rejected', { error: 'signal_exits_no_longer_valid_at_market_price' });
    return { status: 'rejected', reason: 'signal_exits_no_longer_valid_at_market_price' };
  }

  const slPercent = Math.abs(price - result.stopLoss) / price * 100;
  const tpPercent = Math.abs(result.takeProfit - price) / price * 100;
  const riskFraction = leverage * slPercent / 100;
  if (!(riskFraction > 0) || !Number.isFinite(riskFraction)) {
    await updateExecution(db, signalKey, 'rejected', { error: 'invalid_stop_distance' });
    return { status: 'rejected', reason: 'invalid_stop_distance' };
  }
  const capitalUsd = Math.min(capitalConfigured, maxRiskUsd / riskFraction);
  const clientOrderId = `gold-${agent.contract}-${candleAt}-${result.decision}`;
  const candidate = {
    clientOrderId, symbol: agent.contract, exchange: 'bitget',
    side: isLong ? 'LONG' : 'SHORT', capitalUsd, leverage, tpPercent, slPercent,
  };
  const limits = { ...limitsFromEnv(env), allowedSymbols: await allowedSymbolsFor(env, uid) };
  const validation = validateOrder(candidate, limits);
  if (!validation.ok) {
    await updateExecution(db, signalKey, 'rejected', { error: validation.errors.join('; ') });
    return { status: 'rejected', reason: validation.errors.join('; ') };
  }
  // The position list is always required here: it is the duplicate-position guard shared with the app,
  // independent of PORTFOLIO_RISK_MODE.
  const account = await fetchLivePositions('bitget', env);
  if (!account.ok) {
    await updateExecution(db, signalKey, 'rejected', { error: account.error });
    return { status: 'rejected', reason: account.error };
  }
  if (account.positions.some((p) => p.symbol === agent.contract && Number(p.size) > 0)) {
    await updateExecution(db, signalKey, 'rejected', { error: 'contract_already_has_open_position' });
    return { status: 'rejected', reason: 'contract_already_has_open_position' };
  }
  const policy = riskPolicyFromEnv(env);
  const exposure = validatePortfolioExposure(validation.order, account.positions, limits, policy.portfolio);
  if (!exposure.ok) {
    await updateExecution(db, signalKey, 'rejected', { error: exposure.errors.join('; ') });
    return { status: 'rejected', reason: exposure.errors.join('; ') };
  }
  if (exposure.warnings?.length) log('gold_portfolio_risk_advisory', { symbol: agent.contract, warnings: exposure.warnings });

  // Atomically claim this signal before sending any signed exchange request.
  const claim = await db.prepare(`UPDATE strategy_signals SET execution_status='submitting', client_order_id=?1
    WHERE signal_key=?2 AND execution_status='pending'`).bind(clientOrderId, signalKey).run();
  if (Number(claim?.meta?.changes || 0) !== 1) return { status: 'not_claimed', reason: 'signal_already_claimed_or_processed' };
  const recorded = await recordIntent(env, uid, validation.order, 'live');
  if (!recorded) {
    await updateExecution(db, signalKey, 'rejected', { error: 'order_intent_not_recorded' });
    return { status: 'rejected', reason: 'order_intent_not_recorded' };
  }

  try {
    const placed = await placeBitgetLiveOrder(validation.order, env, fetch, price);
    if (!placed.ok) {
      const status = Number(placed.status) >= 500 ? 'ambiguous' : 'rejected';
      await updateExecution(db, signalKey, status, { error: placed.error, clientOrderId });
      await recordOutcome(env, uid, clientOrderId, { status, mode: 'live', httpStatus: placed.status, error: placed.error });
      return { status, reason: placed.error };
    }
    await updateExecution(db, signalKey, 'accepted', {
      exchangeOrderId: placed.exchangeOrderId, clientOrderId,
    });
    await recordOutcome(env, uid, clientOrderId, {
      status: 'accepted', mode: 'live', httpStatus: 200, exchangeOrderId: placed.exchangeOrderId,
    });
    return { status: 'accepted', exchangeOrderId: placed.exchangeOrderId };
  } catch {
    // Never retry an ambiguous exchange submission automatically: that could duplicate a real position.
    await updateExecution(db, signalKey, 'ambiguous', { error: 'exchange_submission_ambiguous', clientOrderId });
    await recordOutcome(env, uid, clientOrderId, { status: 'ambiguous', mode: 'live', httpStatus: 502, error: 'exchange_submission_ambiguous' });
    return { status: 'ambiguous', reason: 'exchange_submission_ambiguous' };
  }
}

async function scanAgentOnce(env, base, agent, scanAt) {
  const contractResponse = await bitgetFetch(env, fetch)(`${base}/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=${agent.contract}`);
  const contractPayload = await contractResponse.json().catch(() => null);
  const contract = contractPayload?.code === '00000' && Array.isArray(contractPayload.data)
    ? contractPayload.data.find((item) => item.symbol === agent.contract && item.symbolStatus === 'normal') : null;
  if (!contractResponse.ok || !contract) return { agentId: agent.id, symbol: agent.symbol, error: 'contract_not_verified' };

  // Signal series. Bitget is asked only for XAUTUSDT; spot gold and currency rates come from the validated provider chain.
  const source = agent.source || { type: 'bitget' };
  let candles15m, candles1h;
  if (source.type === 'fx') {
    [candles15m, candles1h] = await Promise.all([fxBars(env, source.pair, '15m', scanAt), fxBars(env, source.pair, '1h', scanAt)]);
  } else {
    const [g15, g1h] = await Promise.all([fetchBars(env, base, agent.contract, '15m', 220, scanAt), fetchBars(env, base, agent.contract, '1H', 400, scanAt)]);
    requireValid(g15, '15m', 40, scanAt); requireValid(g1h, '1h', 201, scanAt);
    candles15m = g15; candles1h = g1h;
    if (source.type === 'cross') {
      const [f15, f1h] = await Promise.all([fxBars(env, source.pair, '15m', scanAt), fxBars(env, source.pair, '1h', scanAt)]);
      if (!newestBarsAligned(g15, f15) || !newestBarsAligned(g1h, f1h)) throw new Error('fx_bars_not_aligned');
      candles15m = crossSeries(g15, f15, source.op); candles1h = crossSeries(g1h, f1h, source.op);
    }
  }
  requireValid(candles15m, '15m', 40, scanAt); requireValid(candles1h, '1h', 201, scanAt);

  if (String(env.TRADING_MODE || '').toLowerCase() === 'demo') {
    const tickerResponse = await bitgetFetch(env, fetch)(`${base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${agent.contract}`);
    const tickerData = await tickerResponse.json().catch(() => null);
    const mark = Number((Array.isArray(tickerData?.data) ? tickerData.data[0] : tickerData?.data)?.lastPr);
    if (tickerResponse.ok && tickerData?.code === '00000' && mark > 0) {
      await markDemoPositions(env, agent.contract, mark, scanAt);
    }
  }
  const result = evaluateGoldBreakoutRetest({ symbol: agent.symbol, candles15m, candles1h });
  const lastCandleAt = candles15m.at(-1)?.t || null;
  const state = result.state || await loadState(env.LEDGER_DB, agent.id);
  await saveState(env.LEDGER_DB, agent.id, agent.symbol, state, scanAt, lastCandleAt);

  let signalRecorded = false;
  let execution = { status: 'not_applicable' };
  if (result.decision === 'BUY' || result.decision === 'SELL') {
    const signalKey = `${agent.id}:${result.decision}:${lastCandleAt}`;
    // App Auto loop vs server scheduler: when the app owns live Gold execution the scheduler only records signals.
    // Isolated Demo scheduler runs never conflict with the app's live orders and are unaffected.
    const demoRun = String(env.TRADING_MODE || '').toLowerCase() === 'demo';
    const ownedByApp = !demoRun && riskPolicyFromEnv(env).goldOwner === 'app';
    const auto = goldAutoExecute(env) && !ownedByApp && agent.orders !== false;
    const insert = await env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO strategy_signals
      (signal_key, agent_id, symbol, decision, payload_json, created_at, execution_status)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`)
      .bind(signalKey, agent.id, agent.symbol, result.decision, JSON.stringify(result), scanAt, auto ? 'pending' : 'signal_only').run();
    signalRecorded = Number(insert?.meta?.changes || 0) > 0;
    if (signalRecorded && auto) execution = await executeGoldSignal(env, env.LEDGER_DB, result, agent, lastCandleAt, signalKey);
    else if (!auto) execution = { status: 'signal_only', reason: ownedByApp ? 'gold_execution_owned_by_app' : agent.orders === false ? 'cross_agent_proxy_orders_off' : 'auto_execution_not_enabled' };
    else execution = { status: 'already_recorded', reason: 'duplicate_signal_not_reexecuted' };
  }
  return {
    agentId: agent.id, symbol: agent.symbol, contract: agent.contract,
    decision: result.decision, reason: result.reason, signalRecorded,
    execution: execution.status, executionReason: execution.reason || null,
  };
}

const KNOWN_DATA_ERRORS = new Set(['market_data_unavailable', 'invalid_market_data', 'insufficient_completed_market_history', 'fx_data_unavailable', 'fx_bars_not_aligned', 'contract_not_verified']);

/**
 * One agent, one scan. A missing or invalid feed is reported as dataStatus 'data_unavailable' with the reason; a healthy feed
 * that simply has no setup is dataStatus 'ok' with decision NO_TRADE. A failing feed backs off exponentially and is logged
 * once per streak instead of on every run.
 */
async function scanAgent(env, base, agent, scanAt) {
  const key = `gold:${agent.id}`;
  const base0 = { agentId: agent.id, symbol: agent.symbol, contract: agent.contract, dependencies: goldDependencies(agent) };
  const wait = cooldown(key, scanAt);
  if (wait) return { ...base0, error: wait.reason, dataStatus: 'data_unavailable', coolingDown: true, retryInMs: wait.retryInMs };
  let result;
  try {
    result = await scanAgentOnce(env, base, agent, scanAt);
  } catch (error) {
    const message = String(error?.message || '');
    const code = KNOWN_DATA_ERRORS.has(message) || message.startsWith('feed_rejected:') ? message : 'gold_scan_failed';
    result = { ...base0, error: code, ...(error?.feed ? { feed: error.feed } : {}) };
  }
  if (result.error) {
    recordFailure(key, result.error, scanAt);
    const report = shouldReport(key, scanAt);
    if (report.report) log('gold_agent_data_unavailable', { agent: agent.id, reason: result.error, repeatsSuppressed: report.suppressed });
    return { ...base0, ...result, dataStatus: 'data_unavailable' };
  }
  recordSuccess(key);
  return { ...base0, ...result, dataStatus: 'ok' };
}

/**
 * POST /api/strategy/gold-scan. Called by the scheduled GitHub Actions job.
 * Weekdays: Live (subject to every existing gate) and only for strategies in the latest weekend ranking.
 * Weekends: a Demo-configured scheduler keeps forward testing; a Live-configured one does nothing (no account switch).
 */
export async function onRequestPost({ request, env, nowMs }) {
  const expected = env.GOLD_SCHEDULER_TOKEN;
  const supplied = request.headers.get('x-gold-scheduler-token') || '';
  if (!expected || expected.length < 32 || !safeEqual(supplied, expected)) return json({ ok: false, error: 'unauthorized_scheduler' }, 401);
  if (!dbReady(env)) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);

  const requestedMode = String(request.headers.get('x-jp-execution-mode') || '').toLowerCase();
  const base = 'https://api.bitget.com';
  // nowMs is injected by tests only; Pages never sets it.
  const scanAt = typeof nowMs === 'number' ? nowMs : Date.now();
  const weekend = weekendResearchWindow(new Date(scanAt));
  // Never swap accounts on the caller's behalf: a run configured for Live does nothing when Live is unavailable,
  // instead of trading the Demo account in its place. Demo runs only when Demo was asked for or is the configuration.
  const envMode = String(env.TRADING_MODE || '').toLowerCase();
  const wantsLive = requestedMode === 'live' || (requestedMode !== 'demo' && envMode === 'live');
  if (wantsLive && (weekend || envMode === 'demo')) {
    const reason = weekend ? 'live_closed_weekend' : 'live_not_enabled_on_server';
    return json({ ok: true, scannedAt: scanAt, results: [], demoReconciliation: null,
      phase: weekend ? 'weekend_research' : 'weekday_trading', mode: 'live-skipped', reason,
      note: 'Live was requested and is not available now, so nothing was scanned or traded. The account is never switched to Demo automatically; set GOLD_SCHEDULER_MODE=demo to run the Demo forward test.' });
  }
  // The scheduler workflow asks for Demo by default. Live still requires every existing server-side gate.
  const executionEnv = requestedMode === 'demo' || weekend ? { ...env, TRADING_MODE:'demo' } : env;
  const isDemo = executionEnv.TRADING_MODE === 'demo';
  const rankings = isDemo ? null : await loadRankings(env.LEDGER_DB).catch(() => null);
  const results = [];
  const demoReconciliation = isDemo ? await markAllDemoPositions(executionEnv, base, scanAt, bitgetFetch(env, fetch)) : null;
  // One at a time, so the second contract's exposure check sees the first contract's order.
  const allowed = await allowedSymbolsFor(env, String(env.GOLD_AUTOTRADE_UID || '').trim());
  // Demo paper trades every gold contract; Live only the owner's selection.
  const agents = isDemo ? DEMO_GOLD_AGENTS : GOLD_AGENTS.filter((a) => a.contract && isTradableSymbol(a.contract, allowed));
  for (const agent of agents) {
    if (!isDemo) {
      const eligibility = strategyEligibility(rankings, 'gold-breakout-retest', agent.symbol, scanAt);
      if (!eligibility.allowed) {
        results.push({ agentId: agent.id, symbol: agent.symbol, contract: agent.contract, decision: 'NO_TRADE', reason: eligibility.reason,
          signalRecorded: false, execution: 'benched', executionReason: eligibility.reason });
        continue;
      }
    }
    try {
      results.push(await scanAgent(executionEnv, base, agent, scanAt));
    } catch (error) {
      const known = error?.message === 'market_data_unavailable' || error?.message === 'invalid_market_data';
      results.push({ agentId: agent.id, symbol: agent.symbol, error: known ? error.message : 'gold_scan_failed' });
    }
  }
  const ok = agents.length === 0 || results.some((r) => !r.error);
  const unavailable = results.filter((r) => r.dataStatus === 'data_unavailable').map((r) => ({ agentId: r.agentId, reason: r.error, coolingDown: Boolean(r.coolingDown) }));
  return json({
    ok, scannedAt: scanAt, results, demoReconciliation,
    // Missing data is not the same as no opportunity: an agent listed here could not decide at all.
    dataHealth: { agentsWithData: results.length - unavailable.length, agentsWithoutData: unavailable },
    phase: weekend ? 'weekend_research' : 'weekday_trading',
    mode: isDemo ? 'demo' : 'live-or-paper',
    note: isDemo ? (weekend ? 'Weekend forward test: executed in isolated Demo using live Bitget market data; live entries are closed until Monday 00:00 UTC.' : 'Gold scheduler executed in isolated Demo using live Bitget market data; no private exchange order endpoints were called.') : 'Live execution remains subject to explicit server-side Live, UID, sizing, risk, exchange and D1 ledger gates, and to the latest weekend strategy ranking.',
  }, ok ? 200 : 502);
}
