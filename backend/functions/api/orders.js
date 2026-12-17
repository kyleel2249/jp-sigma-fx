import { stopLossEnabled } from '../_lib/stop-policy.js';
import { clientKey, corsHeaders, error, json, log, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { limitsFromEnv, riskPolicyFromEnv, validateOrder, validatePortfolioExposure } from '../_lib/risk.js';
import { normalizeBitgetPositions } from '../_lib/positions.js';
import { bitgetHeaders } from '../_lib/sign.js';
import { makerWaitMs, tryMakerEntry, MARKET_SUFFIX } from '../_lib/maker.js';
import { evaluateSessionSetup, marketIntelligence, currentTradingSession, fxEntryClosed } from '../_lib/session-intelligence.js';
import { reviewOrderIntent, activeRejection } from '../_lib/order-critic.js';
import { executeDemoOrder } from '../_lib/demo-execution.js';
import { bitgetFetch as boundedFetch } from '../_lib/bitget-net.js';
import { bitgetFetch, floorSize, isEgressBlock, priceToTick } from '../_lib/bitget.js';
import { FX_RETEST_AGENTS } from '../_lib/fx-break-retest.js';
import { allowedSymbolsFor, isTradableSymbol, symbolRejection, isForexPerpetualSymbol } from '../_lib/trading-universe.js';
import { FOREX_STRATEGY_ID, validateForexContractSession, validateAutomatedForexOrder, isAutomatedOrderIntent, entryPolicy } from '../_lib/forex-policy.js';

// All exchange traffic from the Worker goes through bounded requests (timeout, GET-only retries, UA header).
// POST requests are never retried, so an ambiguous order is reconciled instead of resent.
const fetch = (url, init) => boundedFetch(url, init);

/** Contracts the server retest scheduler watches. When GOLD_EXECUTION_OWNER=server the app may not place live orders on them. */
export const SERVER_RETEST_CONTRACTS = new Set(FX_RETEST_AGENTS.filter((a) => a.contract).map((a) => a.contract));

/** True when an order request originates from a retest agent (agent/bot/strategy id starts with or contains "gold"). */
export function isRetestAgentOrder(body) {
  return [body?.agentId, body?.botId, body?.botName, body?.strategyId]
    .some((value) => /gold|^FXBR:|^fx-(eurusd|gbpusd|usdjpy|eurgbp|eurjpy)$/i.test(String(value || '')));
}

/** Every live entry must carry its structural stop on the exchange at submission. */
export const ENTRY_STOP_LOSS_POLICY = 'mandatory_exchange_attached_structural_stop';

/** Returns "live" only when BOTH flags are explicitly set; anything else is paper. */
export function tradingMode(env, requestedMode) {
  if (requestedMode === 'demo') return 'demo';
  if (requestedMode === 'live') return env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper';
  return env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper';
}

/** Firebase UID allowlist for Live orders (comma-separated LIVE_TRADING_UIDS). A `*` entry authorizes any signed-in user. */
export function liveTradingUids(env) {
  return String(env.LIVE_TRADING_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Decides how an order is executed. Live is never inferred: it must be requested explicitly and both server
 * flags must be set. Live access requires the caller's UID in LIVE_TRADING_UIDS, or a `*` entry (any signed-in user); an empty list authorizes nobody.
 */
export function resolveExecution(env, requestedMode, uid) {
  if (requestedMode === 'demo') return { mode: 'demo' };
  if (requestedMode !== 'live') return { mode: 'paper' };
  if (tradingMode(env, 'live') !== 'live') {
    return { mode: 'live', denied: 'live_execution_not_enabled', status: 403, message: 'Live mode is not enabled by the server. Demo remains available.' };
  }
  const allowed = liveTradingUids(env);
  if (!uid || !(allowed.includes('*') || allowed.includes(uid))) {
    return { mode: 'live', denied: 'live_not_authorized_for_user', status: 403, message: 'This account is not authorized for Live trading.' };
  }
  return { mode: 'live' };
}

/** Fetches the authenticated server account's current open USDT-perpetual positions for portfolio risk checks. */
export async function fetchLivePositions(exchange, env, fetchImpl = fetch) {
  try {
    if (exchange !== 'bitget') return { ok: false, error: 'unsupported_exchange' };
    if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) {
      return { ok: false, error: 'bitget_credentials_not_configured' };
    }
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return { ok: false, error: endpoint.error };
    const requestPath = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
    const headers = await bitgetHeaders({
      apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY,
      passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath,
    });
    const response = await bitgetFetch(env, fetchImpl)(`${endpoint.base}${requestPath}`, { headers });
    const payload = await response.json().catch(() => null);
    if (isEgressBlock(response.status, payload)) return { ok: false, error: 'bitget_egress_blocked' };
    const positions = normalizeBitgetPositions(payload);
    return response.ok && positions ? { ok: true, positions } : { ok: false, error: 'bitget_positions_unavailable' };
  } catch {
    return { ok: false, error: 'portfolio_positions_unavailable' };
  }
}

function decimalsOf(step) {
  const s = String(step).toLowerCase();
  if (s.includes('e-')) return Number(s.split('e-')[1]);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

/** Rounds a quantity DOWN to the exchange's quantity step. */
export function floorToStep(value, step) {
  if (!(value > 0) || !(step > 0)) return 0;
  const units = Math.floor(value / step + 1e-9);
  return Number((units * step).toFixed(decimalsOf(step)));
}

/** Rounds a price to the nearest tick. */
export function roundToTick(value, tick) {
  if (!(value > 0) || !(tick > 0)) return 0;
  return Number((Math.round(value / tick) * tick).toFixed(decimalsOf(tick)));
}

export function resolveBitgetBaseUrl(value = 'https://api.bitget.com') {
  let parsed;
  try { parsed = new URL(value); } catch { return { ok: false, error: 'invalid_bitget_base_url' }; }
  if (parsed.protocol !== 'https:' || !['api.bitget.com', 'capi.bitget.com'].includes(parsed.hostname)) {
    return { ok: false, error: 'untrusted_bitget_base_url' };
  }
  return { ok: true, base: parsed.origin };
}

/** Bitget classic futures clientOid is limited to 32 documented characters. App UUIDs are compacted losslessly. */
export function normalizeBitgetClientOid(value) {
  const raw = String(value || '').trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return raw.replaceAll('-', '');
  return /^[A-Za-z0-9_.:/-]{1,32}$/.test(raw) ? raw : null;
}

/**
 * Read-only reconciliation for an order POST whose response was lost or ambiguous.
 * Bitget supports querying order detail by the exact clientOid supplied at submission.
 * This helper never resubmits or modifies an order.
 */
export async function reconcileBitgetOrder({ base, credentials, symbol, clientOid, fetchImpl = fetch }) {
  if (!base || !credentials?.apiKey || !credentials?.apiSecret || !credentials?.passphrase ||
      !/^[A-Z0-9]{3,30}$/.test(String(symbol || '')) || !normalizeBitgetClientOid(clientOid)) {
    return { found: false, error: 'reconciliation_input_invalid' };
  }
  const query = new URLSearchParams({ symbol, productType: 'USDT-FUTURES', clientOid: normalizeBitgetClientOid(clientOid) });
  const requestPath = '/api/v2/mix/order/detail?' + query.toString();
  try {
    const headers = await bitgetHeaders({ ...credentials, method: 'GET', requestPath });
    const response = await fetchImpl(base + requestPath, { headers });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.code !== '00000' || !payload?.data?.orderId) {
      return { found: false, error: 'exchange_order_not_confirmed', exchangeCode: payload?.code || response.status };
    }
    const data = payload.data;
    const state = String(data.state || data.status || '').toLowerCase();
    const filled = Number(data.baseVolume || 0);
    const acceptedState = ['live', 'partially_filled', 'filled'].includes(state);
    const cancelledWithFill = state === 'canceled' && Number.isFinite(filled) && filled > 0;
    if (!acceptedState && !cancelledWithFill) {
      return { found: false, error: 'exchange_order_not_active', state };
    }
    return {
      found: true, ok: true, exchangeOrderId: String(data.orderId), clientOrderId: String(data.clientOid || clientOid),
      exchangeState: state, filledSize: Number.isFinite(filled) ? filled : 0,
      entryPrice: Number(data.priceAvg || 0) > 0 ? Number(data.priceAvg) : null,
      reconciled: true,
    };
  } catch {
    return { found: false, error: 'exchange_reconciliation_unavailable' };
  }
}

/** Places a Bitget futures market order with exchange-attached structural SL and TP protection. */
export async function placeBitgetLiveOrder(order, env, fetchImpl = fetch, price) {
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) {
    return { ok: false, status: 503, error: 'bitget_credentials_not_configured' };
  }
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return { ok: false, status: 503, error: endpoint.error };
  if (!(price > 0) || !Number.isFinite(price)) return { ok: false, status: 502, error: 'no_price_for_sizing' };
  const exchangeClientOid = normalizeBitgetClientOid(order.clientOrderId);
  if (!exchangeClientOid) return { ok: false, status: 422, error: 'bitget_client_order_id_invalid' };
  fetchImpl = bitgetFetch(env, fetchImpl);

  const path = '/api/v2/mix/order/place-order';
  const leveragePath = '/api/v2/mix/account/set-leverage';
  const contractsUrl = `${endpoint.base}/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=${encodeURIComponent(order.symbol)}`;
  const contractsResponse = await fetchImpl(contractsUrl);
  const contractsData = await contractsResponse.json().catch(() => null);
  const blocked = { ok: false, status: 503, error: 'bitget_egress_blocked' };
  if (isEgressBlock(contractsResponse.status, contractsData)) return blocked;
  const contract = contractsData?.code === '00000' && Array.isArray(contractsData.data)
    ? contractsData.data.find((item) => item.symbol === order.symbol) : null;
  if (!contractsResponse.ok || !contract || contract.symbolStatus !== 'normal') {
    return { ok: false, status: 422, error: 'bitget_contract_unavailable_or_not_trading' };
  }
  const maxLeverage = Number(contract.maxLever);
  if (Number.isFinite(maxLeverage) && maxLeverage > 0 && order.leverage > maxLeverage) {
    return { ok: false, status: 422, error: 'bitget_contract_leverage_limit_exceeded' };
  }
  const rawSize = order.positionNotionalUsd / price;
  const multiplier = Number(contract.sizeMultiplier);
  const volumePlace = Number(contract.volumePlace);
  if (!(rawSize > 0) || !(multiplier > 0) || !Number.isInteger(volumePlace) || volumePlace < 0 || volumePlace > 12) {
    return { ok: false, status: 422, error: 'bitget_contract_size_rules_invalid' };
  }
  const roundedSize = floorSize(rawSize, multiplier, volumePlace);
  const size = roundedSize.toFixed(volumePlace);
  const minSize = Number(contract.minTradeNum);
  const maxMarketSize = Number(contract.maxMarketOrderQty);
  const minNotional = Number(contract.minTradeUSDT);
  if (!(roundedSize > 0) || (Number.isFinite(minSize) && roundedSize < minSize) ||
      (Number.isFinite(maxMarketSize) && maxMarketSize > 0 && roundedSize > maxMarketSize) ||
      (Number.isFinite(minNotional) && minNotional > 0 && roundedSize * price < minNotional)) {
    return { ok: false, status: 422, error: 'bitget_order_size_outside_contract_limits' };
  }
  const isLong = order.side === 'LONG';
  const pricePlace = Number(contract.pricePlace);
  if (!Number.isInteger(pricePlace) || pricePlace < 0 || pricePlace > 12) {
    return { ok: false, status: 422, error: 'bitget_contract_price_rules_invalid' };
  }
  const takeProfit = priceToTick(price * (1 + (isLong ? 1 : -1) * order.tpPercent / 100), pricePlace, contract.priceEndStep);
  const slOn = stopLossEnabled(env);
  let stopLoss = null;
  let stopLossNumber = null;
  if (slOn) {
    stopLoss = priceToTick(price * (1 - (isLong ? 1 : -1) * order.slPercent / 100), pricePlace, contract.priceEndStep);
    stopLossNumber = Number(stopLoss);
    if (!(stopLossNumber > 0) || (isLong ? stopLossNumber >= price : stopLossNumber <= price)) {
      return { ok: false, status: 422, error: 'bitget_structural_sl_invalid_at_price_precision' };
    }
  }
  const credentials = { apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY, passphrase: env.BITGET_API_PASSPHRASE };

  // Set the requested leverage explicitly; never silently submit at an unknown account leverage.
  const leverageBody = JSON.stringify({
    productType: 'USDT-FUTURES', symbol: order.symbol, marginCoin: 'USDT',
    leverage: String(order.leverage),
  });
  const leverageHeaders = await bitgetHeaders({ ...credentials, requestPath: leveragePath, body: leverageBody });
  const leverageResponse = await fetchImpl(`${endpoint.base}${leveragePath}`, { method: 'POST', headers: leverageHeaders, body: leverageBody });
  const leverageData = await leverageResponse.json().catch(() => null);
  if (isEgressBlock(leverageResponse.status, leverageData)) return blocked;
  if (!leverageResponse.ok || !leverageData || leverageData.code !== '00000') {
    return { ok: false, status: 502, error: `bitget_leverage_rejected:${leverageData?.code ?? leverageResponse.status}` };
  }

  const entry = {
    productType: 'USDT-FUTURES',
    symbol: order.symbol,
    marginMode: 'crossed',
    marginCoin: 'USDT',
    size,
    side: isLong ? 'buy' : 'sell',
    tradeSide: 'open',
    orderType: 'market',
    force: 'GTC',
    clientOid: exchangeClientOid,
    presetStopSurplusPrice: takeProfit,
    ...(slOn ? { presetStopLossPrice: stopLoss } : {}),
  };
  const protection = { stopLossPrice: slOn ? stopLossNumber : null, takeProfitPrice: Number(takeProfit), protectionAccepted: true };
  const waitMs = makerWaitMs(env);
  if (waitMs > 0) {
    // The post-only order carries the same exchange-attached SL and TP as the market order.
    const maker = await tryMakerEntry({
      base: endpoint.base, credentials, orderBody: entry, symbol: order.symbol, long: isLong, pricePlace, waitMs, fetchImpl,
    });
    if (maker.outcome === 'filled') {
      return { ok: true, exchangeOrderId: maker.orderId, clientOrderId: order.clientOrderId, maker: true, ...protection };
    }
    // An unknown post-only outcome is never followed by a market order.
    if (maker.outcome === 'unknown') return { ok: false, status: 502, error: 'bitget_maker_outcome_unknown' };
    if (maker.outcome === 'fallback') entry.clientOid = `${exchangeClientOid.slice(0, 32 - MARKET_SUFFIX.length)}${MARKET_SUFFIX}`;
  }
  const body = JSON.stringify(entry);
  const headers = await bitgetHeaders({ ...credentials, requestPath: path, body });
  let response, data;
  try {
    response = await fetchImpl(`${endpoint.base}${path}`, { method: 'POST', headers, body });
    data = await response.json().catch(() => null);
  } catch {
    const reconciled = await reconcileBitgetOrder({ base: endpoint.base, credentials, symbol: order.symbol, clientOid: entry.clientOid, fetchImpl });
    if (reconciled.found) return { ...reconciled, ...protection };
    return { ok: false, status: 502, error: 'bitget_order_outcome_unknown', reconciliation: reconciled.error, clientOrderId: entry.clientOid };
  }
  if (isEgressBlock(response.status, data)) return blocked;
  if (!response.ok || !data || data.code !== '00000' || !data.data?.orderId) {
    const reconciled = await reconcileBitgetOrder({ base: endpoint.base, credentials, symbol: order.symbol, clientOid: entry.clientOid, fetchImpl });
    if (reconciled.found) return { ...reconciled, ...protection };
    // A transport/server failure or a success envelope without an order ID is ambiguous, not a proven rejection.
    if (!data || response.status >= 500 || data.code === '00000') {
      return { ok: false, status: 502, error: 'bitget_order_outcome_unknown', reconciliation: reconciled.error, clientOrderId: entry.clientOid };
    }
    return { ok: false, status: 502, error: `bitget_order_rejected:${data.code ?? response.status}`, reconciliation: reconciled.error };
  }
  return { ok: true, exchangeOrderId: data.data.orderId, clientOrderId: data.data.clientOid || entry.clientOid, ...protection };
}

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`o:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');

  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit(`ou:${auth.uid}`, 10, 60_000)) return error(429, 'rate_limited');

  let body;
  try {
    body = await request.json();
  } catch {
    return error(400, 'invalid_json');
  }
  // JSON `null`, arrays and primitives parse fine but would crash every property read below.
  if (!body || typeof body !== 'object' || Array.isArray(body)) return error(400, 'invalid_body');

  const requestedMode = body.requestedMode === 'demo' || body.requestedMode === 'live' ? body.requestedMode : undefined;
  const decision = resolveExecution(env, requestedMode, auth.uid);
  if (decision.denied) {
    log('order_live_denied', { uid: auth.uid, reason: decision.denied });
    return json({ ok: false, mode: decision.mode, error: decision.denied, message: decision.message }, decision.status, cors);
  }
  const mode = decision.mode;
  const automated = isAutomatedOrderIntent(body);
  // This check applies equally to Demo and Live, before either execution path can be reached.
  // The dedicated /api/orders/forex-cfd route is the only automated CFD entry route.
  if (automated) {
    if (fxEntryClosed(new Date())) {
      return json({ ok: false, mode, error: 'automated_fx_market_closed', message: 'The FX market is closed or rolling over: automated entries wait.' }, 403, cors);
    }
    // Every agent strategy may trade, Demo and Live alike; the instrument and session limits are the only boundary here.
    const autoPolicy = validateAutomatedForexOrder(body, currentTradingSession(new Date()));
    if (!autoPolicy.ok) {
      log('automated_non_forex_or_out_of_session_rejected', {
        uid: auth.uid, mode, symbol: String(body.symbol || '').slice(0, 24),
        strategyId: String(body.strategyId || '').slice(0, 80), reason: autoPolicy.error
      });
      return json({ ok: false, mode, error: autoPolicy.error,
        message: 'Automated entries are restricted to approved Forex instruments while the FX market is open. Manual orders are not changed.' }, 403, cors);
    }
  }
  if (body.strategyId === FOREX_STRATEGY_ID) {
    const forex = validateForexContractSession(body, Date.now(), { open: entryPolicy(env) === 'open' });
    if (!forex.ok) return json({ok:false,mode,error:forex.errors.join('; ')},422,cors);
    if (currentTradingSession(new Date()) !== forex.session) {
      return json({ok:false,mode,error:'forex_server_session_mismatch'},403,cors);
    }
    // self_approve: the UID allow-list is the owner's approval, here as for every other automated Live order.
    if (mode === 'live' && riskPolicyFromEnv(env).governance !== 'self_approve' && (!body.strategyVersion || !/^[a-f0-9]{64}$/i.test(String(body.holdoutFingerprint || '')) || body.strategyApproval !== 'live_approved')) {
      return json({ok:false,mode,error:'forex_live_strategy_validation_required',
        message:'Forex contract live orders require a versioned strategy, sealed holdout fingerprint and explicit live approval.'},403,cors);
    }
    const forexIntelligence = await marketIntelligence(env);
    if (forexIntelligence.economicEvents?.status !== 'ok' && entryPolicy(env) === 'strict') {
      return json({ok:false,mode,error:'forex_economic_calendar_unavailable'},503,cors);
    }
    if (forexIntelligence.highImpactEventBlocked) {
      return json({ok:false,mode,error:'forex_high_impact_event_block',events:forexIntelligence.blockingEvents || []},403,cors);
    }
  }
  // Bitget is the only exchange, and only the traded contracts may be opened in any mode.
  if (String(body.exchange || '').toLowerCase() !== 'bitget') {
    return json({ ok: false, mode, error: 'unsupported_exchange', message: 'Only Bitget is supported.' }, 400, cors);
  }
  const selectedSymbols = await allowedSymbolsFor(env, auth.uid);
  const allowedSymbols = body.strategyId === FOREX_STRATEGY_ID && isForexPerpetualSymbol(body.symbol)
    ? [...new Set([...selectedSymbols, String(body.symbol).trim().toUpperCase()])]
    : selectedSymbols;
  if (!isTradableSymbol(body.symbol, allowedSymbols)) {
    return json({ ...symbolRejection(body.symbol, allowedSymbols), mode }, 422, cors);
  }
  const limits = limitsFromEnv(env);
  const policy = riskPolicyFromEnv(env);
  // Demo removes strategy-quality and aggregate portfolio caps as hard blockers. Basic finite values,
  // valid direction, positive size and protective stop/target geometry remain mandatory.
  const validationLimits = mode === 'demo' ? {
    ...limits, maxCapitalUsd: 1e9, maxLeverage: 125, maxSlPercent: 100,
    maxOrderNotionalUsd: 1e9, minRewardToRisk: 0,
  } : limits;
  const v = validateOrder(body, { ...validationLimits, allowedSymbols });
  if (!v.ok) {
    log('order_rejected_risk', { uid: auth.uid, errors: v.errors });
    return json({ ok: false, mode, error: v.errors.join('; '), message: v.errors.join('; ') }, 422, cors);
  }

  // App Auto loop vs server scheduler: one owner places live retest-agent orders on the scheduler's contracts.
  const retestOrder = isRetestAgentOrder(body);
  if (mode === 'live' && retestOrder && policy.goldOwner === 'server' && SERVER_RETEST_CONTRACTS.has(v.order.symbol)) {
    log('order_rejected_gold_owner', { uid: auth.uid, symbol: v.order.symbol, owner: policy.goldOwner });
    return json({ ok: false, mode, error: 'gold_execution_owned_by_server',
      message: 'Live retest-agent orders on this contract are placed by the server scheduler (GOLD_EXECUTION_OWNER=server).' }, 409, cors);
  }

  if (automated) {
    // The Critic is advisory while Demo gathers evidence, but its exact-version rejection is always respected.
    // Live requires the Critic ballot and durable audit write to pass; no owner-mode silent override is permitted.
    const review = await reviewOrderIntent(env, { uid: auth.uid, mode, body, order: v.order });
    if (!review.allowed) {
      log('order_critic_refused', { uid: auth.uid, mode, strategyId: body.strategyId, reasons: review.reasons });
      if (mode === 'live') return json({ ok:false, mode, error:review.error || 'critic_refused',
        message:review.reasons.join('; ') || 'Critic did not approve this exact strategy order.' }, review.status || 403, cors);
    }
  }
  if (automated) {
    const session = String(body.session || '').toUpperCase();
    const x = body.sessionEvidence && typeof body.sessionEvidence === 'object' ? body.sessionEvidence : {};
    if (currentTradingSession(new Date()) !== session) return json({ ok:false, mode, error:"server_session_mismatch", message:"Automated order session does not match the server clock." }, 422, cors);
    const selfApprove = policy.governance === 'self_approve';
    const approvalLabelValid = mode === 'live' ? body.strategyApproval === 'live_approved' : ['paper_approved','live_approved'].includes(body.strategyApproval);
    const metadataComplete = mode === 'demo'
      ? Boolean(body.strategyId)
      : selfApprove
        ? Boolean(body.strategyId)
        : Boolean(body.strategyId && body.strategyVersion && /^[a-f0-9]{64}$/i.test(String(body.holdoutFingerprint || '')) && approvalLabelValid);
    if (!['ASIA','NEW_YORK','LONDON'].includes(session) || !metadataComplete) {
      return json({ ok: false, mode, error: 'strategy_approval_metadata_missing', message: 'Automated orders require an active session and a strategy identity; Live also requires its configured approval metadata.' }, 403, cors);
    }
    // Demo remains a genuine market-execution simulator: it may gather incomplete strategy-quality evidence,
    // but it must never simulate a stale or directionally contradictory setup.
    const observedAt = Number(x.observedAtMs);
    if (!Number.isFinite(observedAt) || Math.abs(Date.now() - observedAt) > 60_000) {
      log('order_session_evidence_stale_rejected', { uid: auth.uid, mode, session });
      return json({ ok:false, mode, error:'session_evidence_stale', message:'The setup evidence is missing or older than 60 seconds; refresh the market scan before entry.' }, 422, cors);
    }
    const requestedDirection = String(v.order.side || '').toLowerCase();
    const effectiveSetupType = String(x.setupType || body.setupType || '');
    const mtfRetest = effectiveSetupType === 'forex_mtf_break_retest';
    const counterTrendReversal = effectiveSetupType === 'reversal' && String(x.setupDirection || '').toLowerCase() === requestedDirection &&
      x.liquiditySweep === true && x.reclaim === true && x.displacement === true && x.fvgConfirmed === true &&
      x.bosConfirmed === true && x.retestConfirmed === true && x.cvdConfirmed === true && x.tapeAggressionConfirmed === true;
    const directionFields = mtfRetest ? ['h4Bias','h1Bias','intelligenceDirection'] : ['bias','h4Bias','h1Bias','m15Bias','m5Bias','intelligenceDirection'];
    for (const field of directionFields) {
      const observed = String(x[field] || '').toLowerCase();
      if (['long','short'].includes(observed) && observed !== requestedDirection && !counterTrendReversal) {
        log('order_direction_conflict_rejected', { uid: auth.uid, mode, session, field, requestedDirection, observed });
        return json({ ok:false, mode, error:'timeframe_direction_conflict', field,
          message:'The requested order side conflicts with confirmed directional market evidence.' }, 422, cors);
      }
    }
    if (mtfRetest) {
      const h4Bias = String(x.h4Bias || '').toLowerCase();
      const h1Bias = String(x.h1Bias || '').toLowerCase();
      if (h4Bias !== requestedDirection || h1Bias !== requestedDirection) {
        return json({ ok:false, mode, error:'forex_mtf_h4_h1_alignment_missing',
          message:'Forex MTF entries require independently observed H4 and H1 structure aligned with the requested direction.' }, 422, cors);
      }
      if (x.h1CloseBreakout !== true || x.m5Retest !== true || x.m5Rejection !== true ||
          String(x.m5RejectionDirection || '').toLowerCase() !== requestedDirection) {
        return json({ ok:false, mode, error:'forex_mtf_break_retest_incomplete',
          message:'The strategy must prove a closed H1 breakout and a matching closed M5 retest rejection.' }, 422, cors);
      }
      const m5Bias = String(x.m5Bias || '').toLowerCase();
      const m5RejectionDirection = String(x.m5RejectionDirection || '').toLowerCase();
      if (['long','short'].includes(m5Bias) && m5Bias !== requestedDirection &&
          !(m5RejectionDirection === requestedDirection && x.m5Retest === true && x.m5Rejection === true)) {
        return json({ ok:false, mode, error:'m5_retest_direction_not_confirmed',
          message:'M5 trend opposes the order without a matching retest rejection.' }, 422, cors);
      }
    }
    if ((Number.isFinite(Number(x.intelligenceScore)) && Number(x.intelligenceScore) <= 0) || x.intelligenceApproved === false) {
      return json({ ok:false, mode, error:'intelligence_not_approved', message:'The intelligence verdict explicitly recommends waiting; no order was sent.' }, 422, cors);
    }
    if ((mtfRetest && x.marketDataFresh !== true) || x.marketDataFresh === false) {
      return json({ ok:false, mode, error:'market_data_stale', message:'The setup lacks fresh, measured execution market data.' }, 503, cors);
    }
    if (mtfRetest) {
      const spread = x.spreadBps == null ? NaN : Number(x.spreadBps);
      const slippage = x.expectedSlippageBps == null ? NaN : Number(x.expectedSlippageBps);
      if (!Number.isFinite(spread) || !Number.isFinite(slippage)) {
        return json({ ok:false, mode, error:'mtf_execution_measurement_missing',
          message:'The Forex MTF entry requires measured spread and size-aware order-book slippage.' }, 422, cors);
      }
      if (spread > 12 || slippage > 8) {
        return json({ ok:false, mode, error:'mtf_execution_cost_too_high', spreadBps:spread, expectedSlippageBps:slippage,
          message:'Measured spread or expected slippage exceeds the configured Forex MTF entry limit.' }, 422, cors);
      }
    }
    const intelligence = await marketIntelligence(env);
    if (intelligence.oracleMarketContext?.status !== 'ok') {
      log('order_market_context_degraded', { uid: auth.uid, mode, session, status:intelligence.oracleMarketContext?.status || 'unknown' });
    }
    if (intelligence.highImpactEventNear && !intelligence.highImpactEventBlocked) {
      log('order_high_impact_event_advisory', { uid: auth.uid, mode, session, events: intelligence.blockingEvents });
    }
    if (intelligence.highImpactEventBlocked) {
      log('order_high_impact_event_rejected', { uid: auth.uid, mode, session, events: intelligence.blockingEvents });
      return json({ ok:false, mode, error:'high_impact_event_window', events:intelligence.blockingEvents || [],
        message:'A confirmed high-impact event is inside the configured entry blackout.' }, 403, cors);
    }
    if (mode === 'live' && selfApprove) {
      log('order_live_self_approved', { uid: auth.uid, session, strategyId: body.strategyId });
    } else if (mode === 'live') {
      if (!env.LEDGER_DB?.prepare) return json({ ok: false, mode, error: 'strategy_approval_store_unavailable' }, 503, cors);
      const validation = await env.LEDGER_DB.prepare("SELECT score FROM strategy_experiments WHERE uid=?1 AND session=?2 AND strategy_id=?3 AND strategy_version=?4 AND holdout_fingerprint=?5 AND status='approve_paper' AND score>=80 ORDER BY created_at DESC LIMIT 1").bind(auth.uid,session,body.strategyId,body.strategyVersion,body.holdoutFingerprint).first();
      if (!validation) return json({ ok: false, mode, error: 'session_strategy_not_validated' }, 403, cors);
      const rejected = await activeRejection(env.LEDGER_DB, { uid: auth.uid, session, strategyId: body.strategyId, version: body.strategyVersion });
      if (rejected) return json({ ok:false, mode, error:'strategy_permanently_rejected' }, 403, cors);
      const approval = await env.LEDGER_DB.prepare("SELECT approved FROM live_strategy_approvals WHERE uid=?1 AND session=?2 AND strategy_id=?3 AND strategy_version=?4 AND holdout_fingerprint=?5 AND approved=1 AND (expires_at IS NULL OR expires_at>?6) LIMIT 1").bind(auth.uid,session,body.strategyId,body.strategyVersion,body.holdoutFingerprint,Date.now()).first();
      if (!approval) return json({ ok: false, mode, error: 'live_strategy_governance_approval_missing' }, 403, cors);
    }
    if (mode === 'live') {
      const gate = evaluateSessionSetup(session, {
        ...x,
        setupType: x.setupType || body.setupType,
        direction: requestedDirection,
        strategyApproval: body.strategyApproval,
        evidenceFamilies: body.evidenceFamilies || {},
        riskApproved: v.ok,
        marketDataFresh: x.marketDataFresh === true,
        highImpactEventBlocked: intelligence.highImpactEventBlocked
      });
      if (!gate.allowed) {
        log('order_session_policy_rejected', { uid: auth.uid, mode, session, strategyId: body.strategyId, reasons: gate.reasons });
        return json({ ok:false, mode, error:'session_setup_not_approved', reasons:gate.reasons,
          message:'The directional setup, independent evidence families, execution conditions or risk checks did not approve this exact side.' }, 422, cors);
      }
    }
  }  if (mode === 'demo') {
    try {
      const tickerUrl = `https://api.bitget.com/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(v.order.symbol)}`;
      const tickerResponse = await bitgetFetch(env, fetch)(tickerUrl);
      const tickerData = await tickerResponse.json().catch(() => null);
      const price = Number((Array.isArray(tickerData?.data) ? tickerData.data[0] : tickerData?.data)?.lastPr);
      if (!tickerResponse.ok || tickerData?.code !== '00000' || !(price > 0)) {
        return json({ok:false,mode,error:'bitget_ticker_unavailable',message:'Live market price unavailable; Demo order was not simulated.'},502,cors);
      }
      const simulation = await executeDemoOrder(env,v.order,price,{
        uid:auth.uid,source:automated?'app-agent':'app',agentId:body.agentId,
        session:body.session,strategyApproval:body.strategyApproval,strategyId:body.strategyId,
        strategyValidation:body.strategyValidation || 'observational_only',
      });
      if (!simulation.ok) return json({ok:false,mode,error:simulation.error,message:simulation.error},simulation.status||503,cors);
      log('order_demo_simulated',{uid:auth.uid,symbol:v.order.symbol,side:v.order.side,duplicate:simulation.duplicate===true});
      return json({...simulation,mode,exchangeOrderId:null,simulatedOrderId:simulation.orderId,
        message:simulation.message || 'Existing Demo order returned by idempotency key.'},200,cors);
    } catch {
      return json({ok:false,mode,error:'demo_simulation_failed',message:'Demo simulation failed; no exchange order was sent.'},502,cors);
    }
  }
  if (mode === 'paper') {
    log('order_paper', { uid: auth.uid, symbol: v.order.symbol, side: v.order.side });
    return json({ ok: true, mode, exchangeOrderId: null,
      message: 'Paper mode: order validated and simulated; nothing was sent to an exchange.' }, 200, cors);
  }

  // The server independently verifies existing account exposure; client-side SafetyGate is not trusted as authority.
  // Advisory mode tolerates an unavailable position list for exposure purposes, but retest-agent orders still need it
  // so that a second position on the same contract is never opened.
  const account = await fetchLivePositions(v.order.exchange, env);
  if (!account.ok && (policy.portfolio !== 'advisory' || retestOrder)) {
    return json({ ok: false, mode, error: account.error, message: 'Unable to verify current exchange positions; live order was not sent.' }, 503, cors);
  }
  if (retestOrder && account.ok && account.positions.some((p) => p.symbol === v.order.symbol && Number(p.size) > 0)) {
    log('order_rejected_gold_duplicate_position', { uid: auth.uid, symbol: v.order.symbol });
    return json({ ok: false, mode, error: 'contract_already_has_open_position', message: 'This contract already has an open position; the retest strategy allows one position per contract.' }, 409, cors);
  }
  const portfolioVerdict = validatePortfolioExposure(v.order, account.ok ? account.positions : null, limits, policy.portfolio);
  if (!portfolioVerdict.ok) {
    log('order_rejected_portfolio_risk', { uid: auth.uid, exchange: v.order.exchange, symbol: v.order.symbol, errors: portfolioVerdict.errors });
    return json({ ok: false, mode, error: portfolioVerdict.errors.join('; '), message: portfolioVerdict.errors.join('; ') }, 422, cors);
  }
  if (portfolioVerdict.warnings?.length) {
    log('order_portfolio_risk_advisory', { uid: auth.uid, exchange: v.order.exchange, symbol: v.order.symbol, warnings: portfolioVerdict.warnings });
  }

  try {
    let price;
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return json({ ok: false, mode, error: endpoint.error, message: endpoint.error }, 503, cors);
    const tickerUrl = `${endpoint.base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(v.order.symbol)}`;
    const tickerResponse = await bitgetFetch(env, fetch)(tickerUrl);
    const tickerData = await tickerResponse.json().catch(() => null);
    price = Number((Array.isArray(tickerData?.data) ? tickerData.data[0] : tickerData?.data)?.lastPr);
    if (isEgressBlock(tickerResponse.status, tickerData)) {
      return json({ ok: false, mode, error: 'bitget_egress_blocked', message: 'Bitget refused this server, so no order was sent. Device execution in the app can place it.' }, 503, cors);
    }
    if (!tickerResponse.ok || tickerData?.code !== '00000' || !(price > 0)) {
      return json({ ok: false, mode, error: 'bitget_ticker_unavailable', message: 'Unable to obtain a valid Bitget USDT futures price.' }, 502, cors);
    }
    const r = await placeBitgetLiveOrder(v.order, env, fetch, price);
    log('order_live', { uid: auth.uid, exchange: 'bitget', symbol: v.order.symbol, ok: r.ok });
    if (!r.ok) return json({ ok: false, mode, error: r.error, message: r.error }, r.status, cors);
    return json({ ok: true, mode, exchangeOrderId: r.exchangeOrderId, stopLossPrice: r.stopLossPrice, protectionAccepted: r.protectionAccepted,
      // The message must match what was actually attached: with STOP_LOSS_ENABLED=false only take-profit is sent.
      message: r.stopLossPrice != null
        ? 'Bitget entry accepted with exchange-attached structural stop-loss and take-profit.'
        : 'Bitget entry accepted with an exchange-attached take-profit. No stop-loss was attached (STOP_LOSS_ENABLED is off).' }, 200, cors);
  } catch (e) {
    log('order_live_failed', { uid: auth.uid, exchange: v.order.exchange, message: String(e.message || e) });
    return json({ ok: false, mode, error: 'exchange_unreachable', message: 'exchange_unreachable' }, 502, cors);
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
