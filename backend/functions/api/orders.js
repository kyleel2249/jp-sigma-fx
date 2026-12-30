import { stopLossEnabled } from '../_lib/stop-policy.js';
import { clientKey, corsHeaders, error, json, log, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { limitsFromEnv, validateOrder } from '../_lib/risk.js';
import { normalizeBitgetPositions } from '../_lib/positions.js';
import { bitgetHeaders } from '../_lib/sign.js';
import { makerWaitMs, tryMakerEntry, MARKET_SUFFIX } from '../_lib/maker.js';
import { bitgetFetch as boundedFetch } from '../_lib/bitget-net.js';
import { bitgetFetch, floorSize, isEgressBlock, priceToTick } from '../_lib/bitget.js';
import { allowedSymbolsFor, isTradableSymbol, symbolRejection, TRADING_SYMBOLS } from '../_lib/trading-universe.js';
import { validateForexContractSession } from '../_lib/forex-policy.js';
import { advanceRun, checkConfirmation, loadRun, recordable, runFromOrderRequest, saveRun, tapFetch } from '../_lib/execution-verification.js';
import { placeDemoOrder } from '../_lib/demo-execution.js';

// All exchange traffic from the Worker goes through bounded requests (timeout, GET-only retries, UA header).
// POST requests are never retried, so an ambiguous order is reconciled instead of resent.
const fetch = (url, init) => boundedFetch(url, init);

/** Live and Demo are independent execution adapters. Demo is internal and never falls back to Live. */
export function tradingMode(env, requestedMode) {
  if (requestedMode === 'demo' && env.DEMO_ENABLED !== 'false') return 'demo';
  return requestedMode === 'live' && env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'disabled';
}

/** UID allowlist for Live orders (comma-separated LIVE_TRADING_UIDS). A `*` entry authorizes any caller (open access). */
export function liveTradingUids(env) {
  return String(env.LIVE_TRADING_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Decides how an order is executed. Live is never inferred: it must be requested explicitly and both server
 * flags must be set. Live access requires the caller's UID in LIVE_TRADING_UIDS, or a `*` entry (any signed-in user); an empty list authorizes nobody.
 */
export function resolveExecution(env, requestedMode, uid) {
  if (requestedMode === 'demo') {
    if (env.DEMO_ENABLED === 'false') return { mode: 'demo', denied: 'demo_execution_disabled', status: 403, message: 'Demo execution is disabled by server configuration.' };
    return { mode: 'demo' };
  }
  if (requestedMode !== 'live') return { mode: 'disabled', denied: 'execution_mode_required', status: 400, message: 'Submit requestedMode=live or requestedMode=demo.' };
  if (tradingMode(env, requestedMode) !== 'live') {
    return { mode: 'live', denied: 'live_execution_not_enabled', status: 403, message: 'Live mode is not enabled by the server.' };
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
    // 'new' and 'cancelled' are the unified-account spellings of 'live' and 'canceled'.
    const acceptedState = ['live', 'new', 'partially_filled', 'filled'].includes(state);
    const cancelledWithFill = (state === 'canceled' || state === 'cancelled') && Number.isFinite(filled) && filled > 0;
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

/**
 * True only when Bitget positively reports a one-way account holding the opposite side. Netting the new order against it
 * would close the other agent's trade. An unreadable answer is not a reason to refuse an entry.
 */
export async function oneWayConflict(order, env, fetchImpl) {
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return false;
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return false;
  try {
    const requestPath = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
    const headers = await bitgetHeaders({ apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY,
      passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath });
    const response = await bitgetFetch(env, fetchImpl)(`${endpoint.base}${requestPath}`, { headers });
    const rows = (await response.json().catch(() => null))?.data;
    return Array.isArray(rows) && rows.some((p) => p.symbol === order.symbol && p.posMode === 'one_way_mode' &&
      Number(p.total) > 0 && p.holdSide === (order.side === 'LONG' ? 'short' : 'long'));
  } catch {
    return false;
  }
}

/** Places a Bitget USDT-perpetual market order; take-profit is configured and stop-loss remains optional by server policy. */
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
  const minSize = Number(contract.minTradeNum);
  const maxMarketSize = Number(contract.maxMarketOrderQty);
  const minNotional = Number(contract.minTradeUSDT);
  const requiredSize = Math.max(
    rawSize,
    Number.isFinite(minSize) && minSize > 0 ? minSize : 0,
    Number.isFinite(minNotional) && minNotional > 0 ? minNotional / price : 0,
  );
  // Round UP to the first valid exchange lot when the requested notional is below Bitget's minimum.
  // This deliberately replaces stop-distance/risk-budget sizing; Bitget still validates actual margin on submission.
  const units = Math.ceil(requiredSize / multiplier - 1e-10);
  const roundedSize = Number((units * multiplier).toFixed(volumePlace));
  const size = roundedSize.toFixed(volumePlace);
  if (!(roundedSize > 0) ||
      (Number.isFinite(maxMarketSize) && maxMarketSize > 0 && roundedSize > maxMarketSize)) {
    return { ok: false, status: 422, error: 'bitget_order_size_outside_contract_limits',
      requestedNotionalUsd: order.positionNotionalUsd, requiredMinimumNotionalUsd: minNotional || null,
      resultingNotionalUsd: roundedSize * price, maximumQuantity: maxMarketSize || null };
  }
  const isLong = order.side === 'LONG';
  const pricePlace = Number(contract.pricePlace);
  if (!Number.isInteger(pricePlace) || pricePlace < 0 || pricePlace > 12) {
    return { ok: false, status: 422, error: 'bitget_contract_price_rules_invalid' };
  }
  const minimumNetTpPct = 0.23; // 0.20% estimated round-trip costs + 0.03% rounding margin.
  const effectiveTpPct = Math.max(Number(order.tpPercent) || 0, minimumNetTpPct);
  const takeProfit = priceToTick(price * (1 + (isLong ? 1 : -1) * effectiveTpPct / 100), pricePlace, contract.priceEndStep);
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
      return { ok: true, exchangeOrderId: maker.orderId, clientOrderId: order.clientOrderId, exchangeClientOrderId: exchangeClientOid, maker: true, ...protection };
    }
    // An unknown post-only outcome is never followed by a market order.
    if (maker.outcome === 'unknown') return { ok: false, status: 502, error: 'bitget_maker_outcome_unknown', exchangeClientOrderId: exchangeClientOid };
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
    if (reconciled.found) return { ...reconciled, exchangeClientOrderId: entry.clientOid, ...protection };
    return { ok: false, status: 502, error: 'bitget_order_outcome_unknown', reconciliation: reconciled.error, clientOrderId: entry.clientOid, exchangeClientOrderId: entry.clientOid };
  }
  if (isEgressBlock(response.status, data)) return blocked;
  if (!response.ok || !data || data.code !== '00000' || !data.data?.orderId) {
    const reconciled = await reconcileBitgetOrder({ base: endpoint.base, credentials, symbol: order.symbol, clientOid: entry.clientOid, fetchImpl });
    if (reconciled.found) return { ...reconciled, exchangeClientOrderId: entry.clientOid, ...protection };
    // A transport/server failure or a success envelope without an order ID is ambiguous, not a proven rejection.
    if (!data || response.status >= 500 || data.code === '00000') {
      return { ok: false, status: 502, error: 'bitget_order_outcome_unknown', reconciliation: reconciled.error, clientOrderId: entry.clientOid, exchangeClientOrderId: entry.clientOid };
    }
    return { ok: false, status: 502, error: `bitget_order_rejected:${data.code ?? response.status}`, reconciliation: reconciled.error };
  }
  return { ok: true, exchangeOrderId: data.data.orderId, clientOrderId: data.data.clientOid || entry.clientOid, exchangeClientOrderId: entry.clientOid, ...protection };
}

/** Handles the order, records its verification stages, and reports whether Bitget has confirmed a fill. */
export async function onRequestPost(context) {
  const { request, env } = context;
  const trail = { uid: null, body: null, calls: [], strategyErrors: null };
  const response = await handleOrder(context, trail);
  if (!trail.uid || trail.body?.requestedMode === 'demo' || !recordable(trail.body)) return response;
  const payload = await response.clone().json().catch(() => null);
  // A repeated clientOrderId must not overwrite what is already proven.
  if (await loadRun(env, trail.uid, trail.body.clientOrderId)) return response;
  const run = runFromOrderRequest({ ...trail, status: response.status, payload });
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (run.open && endpoint.ok) {
    try { await checkConfirmation(run, env, endpoint.base, Date.now()); } catch { /* stays PENDING and is checked again */ }
  }
  await saveRun(env, run);
  const confirmed = run.stages.EXCHANGE_CONFIRMATION.status === 'PASSED';
  if (confirmed && typeof context.waitUntil === 'function') {
    context.waitUntil(advanceRun(run, env, endpoint.base).then((r) => saveRun(env, r)).catch(() => {}));
  }
  if (!payload?.ok) return response;
  return new Response(JSON.stringify({ ...payload, executionConfirmed: confirmed,
    exchangeState: run.stages.EXCHANGE_CONFIRMATION.evidence?.state ?? null,
    entryPrice: run.avg_price || payload.entryPrice,
    message: confirmed ? `Bitget confirmed the fill. ${payload.message}`
      : `Bitget acknowledged the order but has not confirmed a fill: ${run.stages.EXCHANGE_CONFIRMATION.reason}.` }),
  { status: response.status, headers: response.headers });
}

async function handleOrder({ request, env }, trail) {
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

  trail.uid = auth.uid;
  trail.body = body;
  const requestedMode = body.requestedMode === 'live' || body.requestedMode === 'demo' ? body.requestedMode : undefined;
  const decision = resolveExecution(env, requestedMode, auth.uid);
  if (decision.denied) {
    log('order_live_denied', { uid: auth.uid, reason: decision.denied });
    return json({ ok: false, mode: decision.mode, error: decision.denied, message: decision.message }, decision.status, cors);
  }
  const mode = decision.mode;
  const isCloseOnly = body.reduceOnly === true || body.reduce === true ||
    String(body.tradeSide || '').toLowerCase() === 'close' || String(body.action || '').toLowerCase() === 'close';
  // Bitget is the only exchange, and only the traded contracts may be opened in any mode.
  if (String(body.exchange || '').toLowerCase() !== 'bitget') {
    return json({ ok: false, mode, error: 'unsupported_exchange', message: 'Only Bitget is supported.' }, 400, cors);
  }
  // New entries are pinned to the one contract and do not depend on legacy per-user pair selections.
  // Close-only requests may still use the account's recorded universe so old positions can be exited.
  const allowedSymbols = isCloseOnly ? [...TRADING_SYMBOLS] : await allowedSymbolsFor(env, auth.uid);
  if (isCloseOnly && !isTradableSymbol(body.symbol, allowedSymbols)) {
    return json({ ...symbolRejection(body.symbol, allowedSymbols), mode }, 422, cors);
  }
  if (!isCloseOnly) {
    // Single authoritative MTF decision validation; close/reduce orders remain available independently.
    const now = new Date();
    const strategyDecision = validateForexContractSession(body, now.getTime());
    if (!strategyDecision.ok) {
      trail.strategyErrors = strategyDecision.errors;
      log('mtf_strategy_decision_rejected', { uid: auth.uid, errors: strategyDecision.errors });
      return json({ ok:false, mode, error:strategyDecision.errors.join('; '), reasons:strategyDecision.errors }, 422, cors);
    }
  }
  const limits = limitsFromEnv(env);
  const v = validateOrder(body, { ...limits, allowedSymbols });
  if (!v.ok) {
    log('order_rejected_risk', { uid: auth.uid, errors: v.errors });
    return json({ ok: false, mode, error: v.errors.join('; '), message: v.errors.join('; ') }, 422, cors);
  }

  // Application exposure, position-count and duplicate-position restrictions are disabled.
  // Bitget validates actual available margin and contract constraints when the order is submitted.

  try {
    let price;
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return json({ ok: false, mode, error: endpoint.error, message: endpoint.error }, 503, cors);
    const tickerUrl = `${endpoint.base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(v.order.symbol)}`;
    const tapped = tapFetch(fetch, trail.calls);
    const tickerResponse = await bitgetFetch(env, tapped)(tickerUrl);
    const tickerData = await tickerResponse.json().catch(() => null);
    price = Number((Array.isArray(tickerData?.data) ? tickerData.data[0] : tickerData?.data)?.lastPr);
    if (isEgressBlock(tickerResponse.status, tickerData)) {
      return json({ ok: false, mode, error: 'bitget_egress_blocked', message: 'Bitget refused the server connection, so no order was sent. Restore server connectivity before retrying.' }, 503, cors);
    }
    if (!tickerResponse.ok || tickerData?.code !== '00000' || !(price > 0)) {
      return json({ ok: false, mode, error: 'bitget_ticker_unavailable', message: 'Unable to obtain a valid Bitget USDT futures price.' }, 502, cors);
    }
    if (mode === 'demo') {
      const tickerRow = Array.isArray(tickerData?.data) ? tickerData.data[0] : tickerData?.data;
      const quote = {
        bid: Number(tickerRow?.bidPr),
        ask: Number(tickerRow?.askPr),
        observedAtMs: Number(tickerRow?.ts || tickerData?.requestTime),
      };
      const demoOrder = { ...v.order, strategyId: body.strategyId || null, agentId: body.agentId || body.agent || null, botId: body.botId || null };
      const simulated = await placeDemoOrder({ db: env.LEDGER_DB, uid: auth.uid, order: demoOrder, quote, env, now: Date.now() });
      if (!simulated.ok) return json({ ok: false, mode, simulated: true, error: simulated.error, message: simulated.error, ...simulated }, simulated.status || 422, cors);
      log('order_demo_simulated', { uid: auth.uid, symbol: v.order.symbol, side: v.order.side, clientOrderId: v.order.clientOrderId });
      return json({ ...simulated, mode: 'demo', simulated: true }, 200, cors);
    }
    if (await oneWayConflict(v.order, env, tapped)) {
      const message = 'Bitget is in one-way mode with an opposite position open. Enable hedge mode to hold long and short together.';
      return json({ ok: false, mode, error: 'bitget_one_way_mode_opposite_position', message }, 409, cors);
    }
    const r = await placeBitgetLiveOrder(v.order, env, tapped, price);
    log('order_live', { uid: auth.uid, exchange: 'bitget', symbol: v.order.symbol, ok: r.ok });
    if (!r.ok) return json({ ok: false, mode, error: r.error, message: r.error, exchangeClientOrderId: r.exchangeClientOrderId }, r.status, cors);
    return json({ ok: true, mode, exchangeOrderId: r.exchangeOrderId, exchangeClientOrderId: r.exchangeClientOrderId, entryPrice: price, stopLossPrice: r.stopLossPrice, protectionAccepted: r.protectionAccepted,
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
