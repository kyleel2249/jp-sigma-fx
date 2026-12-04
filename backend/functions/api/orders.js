import { clientKey, corsHeaders, error, json, log, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { limitsFromEnv, riskPolicyFromEnv, validateOrder, validatePortfolioExposure } from '../_lib/risk.js';
import { normalizeBitgetPositions, normalizeBybitPositions } from '../_lib/positions.js';
import { bybitHeaders, bitgetHeaders } from '../_lib/sign.js';
import { makerWaitMs, tryMakerEntry, MARKET_SUFFIX } from '../_lib/maker.js';
import { evaluateSessionSetup, marketIntelligence, currentTradingSession, isDayTraderSymbol } from '../_lib/session-intelligence.js';
import { executeDemoOrder } from '../_lib/demo-execution.js';
import { bitgetFetch as boundedFetch } from '../_lib/bitget-net.js';
import { bitgetFetch, floorSize, isEgressBlock, priceToTick } from '../_lib/bitget.js';
import { GOLD_AGENTS } from '../_lib/gold-breakout-retest.js';

// All exchange traffic from the Worker goes through bounded requests (timeout, GET-only retries, UA header).
// POST requests are never retried, so an ambiguous order is reconciled instead of resent.
const fetch = (url, init) => boundedFetch(url, init);

/** Contracts the server Gold scheduler trades. When GOLD_EXECUTION_OWNER=server the app may not place live orders on them. */
export const SERVER_GOLD_CONTRACTS = new Set(GOLD_AGENTS.filter((a) => a.contract).map((a) => a.contract));

/** True when an order request originates from a Gold agent (agent/bot/strategy id starts with or contains "gold"). */
export function isGoldAgentOrder(body) {
  return [body?.agentId, body?.botId, body?.botName, body?.strategyId]
    .some((value) => /gold/i.test(String(value || '')));
}

/** Every live entry must carry its structural stop on the exchange at submission. */
export const ENTRY_STOP_LOSS_POLICY = 'mandatory_exchange_attached_structural_stop';

/** Returns "live" only when BOTH flags are explicitly set; anything else is paper. */
export function tradingMode(env, requestedMode) {
  if (requestedMode === 'demo') return 'demo';
  if (requestedMode === 'live') return env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper';
  return env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper';
}

/** Optional Firebase UID restriction for Live orders (comma-separated LIVE_TRADING_UIDS). */
export function liveTradingUids(env) {
  return String(env.LIVE_TRADING_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Decides how an order is executed. Live is never inferred: it must be requested explicitly and both server
 * flags must be set. Live access requires an explicit Firebase UID allowlist; '*' is an explicit
 * opt-in to all authenticated users and an empty list authorizes nobody.
 */
export function resolveExecution(env, requestedMode, uid) {
  if (requestedMode === 'demo') return { mode: 'demo' };
  if (requestedMode !== 'live') return { mode: 'paper' };
  if (tradingMode(env, 'live') !== 'live') {
    return { mode: 'live', denied: 'live_execution_not_enabled', status: 403, message: 'Live mode is not enabled by the server. Demo remains available.' };
  }
  const allowed = liveTradingUids(env);
  const open = allowed.includes('*');
  if (!open && !allowed.includes(uid)) {
    return { mode: 'live', denied: 'live_not_authorized_for_user', status: 403, message: 'This account is not authorized for Live trading.' };
  }
  return { mode: 'live' };
}

/** Fetches the authenticated server account's current open USDT-perpetual positions for portfolio risk checks. */
export async function fetchLivePositions(exchange, env, fetchImpl = fetch) {
  try {
    if (exchange === 'bybit') {
      if (!env.BYBIT_API_KEY || !env.BYBIT_API_SECRET) return { ok: false, error: 'bybit_credentials_not_configured' };
      const endpoint = resolveBybitBaseUrl(env.BYBIT_BASE_URL);
      if (!endpoint.ok) return { ok: false, error: endpoint.error };
      const query = 'category=linear&settleCoin=USDT&limit=200';
      const headers = await bybitHeaders({ apiKey: env.BYBIT_API_KEY, apiSecret: env.BYBIT_API_SECRET, body: query });
      const response = await fetchImpl(`${endpoint.base}/v5/position/list?${query}`, { headers });
      const payload = await response.json().catch(() => null);
      const positions = normalizeBybitPositions(payload);
      return response.ok && positions ? { ok: true, positions } : { ok: false, error: 'bybit_positions_unavailable' };
    }
    if (exchange === 'bitget') {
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
    }
    return { ok: false, error: 'unsupported_exchange' };
  } catch {
    return { ok: false, error: 'portfolio_positions_unavailable' };
  }
}

export function resolveBybitBaseUrl(value) {
  if (!value) return { ok: false, error: 'bybit_base_url_not_configured' };
  let parsed;
  try { parsed = new URL(value); } catch { return { ok: false, error: 'invalid_bybit_base_url' }; }
  if (parsed.protocol !== 'https:' || !['api.bybit.com', 'api-testnet.bybit.com'].includes(parsed.hostname)) {
    return { ok: false, error: 'untrusted_bybit_base_url' };
  }
  return { ok: true, base: parsed.origin };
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

/** Reads Bybit v5 linear contract rules (tick size, quantity step, limits). Returns null unless the contract is trading. */
export async function fetchBybitInstrument(base, symbol, fetchImpl = fetch) {
  const res = await fetchImpl(`${base}/v5/market/instruments-info?category=linear&symbol=${encodeURIComponent(symbol)}`);
  const data = await res.json().catch(() => null);
  const item = data?.retCode === 0 && Array.isArray(data.result?.list)
    ? data.result.list.find((i) => i.symbol === symbol) : null;
  if (!res.ok || !item || item.status !== 'Trading') return null;
  return item;
}

export async function placeBybitLiveOrder(order, env, fetchImpl = fetch, price) {
  if (!env.BYBIT_API_KEY || !env.BYBIT_API_SECRET) return { ok: false, status: 503, error: 'bybit_credentials_not_configured' };
  const endpoint = resolveBybitBaseUrl(env.BYBIT_BASE_URL);
  if (!endpoint.ok) return { ok: false, status: 503, error: endpoint.error };
  const base = endpoint.base;
  if (!(price > 0) || !Number.isFinite(price)) return { ok: false, status: 502, error: 'no_price_for_sizing' };

  // Size and price from the exchange's own contract rules; a fixed 4-decimal format is rejected by the exchange
  // for most symbols and collapses to 0 for low-priced ones.
  const instrument = await fetchBybitInstrument(base, order.symbol, fetchImpl);
  if (!instrument) return { ok: false, status: 422, error: 'bybit_contract_unavailable_or_not_trading' };
  const tick = Number(instrument.priceFilter?.tickSize);
  const step = Number(instrument.lotSizeFilter?.qtyStep);
  const minQty = Number(instrument.lotSizeFilter?.minOrderQty);
  const maxMarketQty = Number(instrument.lotSizeFilter?.maxMktOrderQty);
  const minNotional = Number(instrument.lotSizeFilter?.minNotionalValue);
  const maxLeverage = Number(instrument.leverageFilter?.maxLeverage);
  if (!(tick > 0) || !(step > 0)) return { ok: false, status: 422, error: 'bybit_contract_size_rules_invalid' };
  if (Number.isFinite(maxLeverage) && maxLeverage > 0 && order.leverage > maxLeverage) {
    return { ok: false, status: 422, error: 'bybit_contract_leverage_limit_exceeded' };
  }
  const qtyValue = floorToStep((order.positionNotionalUsd * 1) / price, step);
  if (!(qtyValue > 0) || (Number.isFinite(minQty) && minQty > 0 && qtyValue < minQty) ||
      (Number.isFinite(maxMarketQty) && maxMarketQty > 0 && qtyValue > maxMarketQty) ||
      (Number.isFinite(minNotional) && minNotional > 0 && qtyValue * price < minNotional)) {
    return { ok: false, status: 422, error: 'bybit_order_size_outside_contract_limits' };
  }
  const isLong = order.side === 'LONG';
  const tpValue = roundToTick(price * (1 + (isLong ? 1 : -1) * (order.tpPercent / 100)), tick);
  const stopValue = roundToTick(price * (1 - (isLong ? 1 : -1) * (order.slPercent / 100)), tick);
  const exitsOnCorrectSide = isLong
    ? tpValue > price && stopValue > 0 && stopValue < price
    : tpValue > 0 && tpValue < price && stopValue > price;
  if (!exitsOnCorrectSide) return { ok: false, status: 422, error: 'bybit_tp_or_structural_sl_invalid_at_tick_resolution' };

  // Set the requested leverage explicitly; never silently submit at an unknown account leverage.
  // retCode 110043 means the leverage already has the requested value.
  const leverageBody = JSON.stringify({
    category: 'linear', symbol: order.symbol,
    buyLeverage: String(order.leverage), sellLeverage: String(order.leverage),
  });
  const leverageHeaders = await bybitHeaders({ apiKey: env.BYBIT_API_KEY, apiSecret: env.BYBIT_API_SECRET, body: leverageBody });
  const leverageResponse = await fetchImpl(`${base}/v5/position/set-leverage`, { method: 'POST', headers: leverageHeaders, body: leverageBody });
  const leverageData = await leverageResponse.json().catch(() => null);
  if (!leverageData || (leverageData.retCode !== 0 && leverageData.retCode !== 110043)) {
    return { ok: false, status: 502, error: `bybit_leverage_rejected:${leverageData?.retCode ?? leverageResponse.status}` };
  }

  const body = JSON.stringify({
    category: 'linear',
    symbol: order.symbol,
    side: isLong ? 'Buy' : 'Sell',
    orderType: 'Market',
    qty: qtyValue.toFixed(decimalsOf(step)),
    tpslMode: 'Full',
    takeProfit: tpValue.toFixed(decimalsOf(tick)),
    stopLoss: stopValue.toFixed(decimalsOf(tick)),
    tpTriggerBy: 'MarkPrice',
    slTriggerBy: 'MarkPrice',
    orderLinkId: order.clientOrderId, // exchange-side idempotency key
  });
  const headers = await bybitHeaders({ apiKey: env.BYBIT_API_KEY, apiSecret: env.BYBIT_API_SECRET, body });
  const res = await fetchImpl(`${base}/v5/order/create`, { method: 'POST', headers, body });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.retCode !== 0) {
    return { ok: false, status: 502, error: `bybit_rejected:${data ? data.retCode : res.status}` };
  }
  return { ok: true, exchangeOrderId: data.result && data.result.orderId, stopLossPrice: stopValue, protectionAccepted: true };
}


export function resolveBitgetBaseUrl(value = 'https://api.bitget.com') {
  let parsed;
  try { parsed = new URL(value); } catch { return { ok: false, error: 'invalid_bitget_base_url' }; }
  if (parsed.protocol !== 'https:' || !['api.bitget.com', 'capi.bitget.com'].includes(parsed.hostname)) {
    return { ok: false, error: 'untrusted_bitget_base_url' };
  }
  return { ok: true, base: parsed.origin };
}

/** Places a Bitget futures market order with exchange-attached structural SL and TP protection. */
export async function placeBitgetLiveOrder(order, env, fetchImpl = fetch, price) {
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) {
    return { ok: false, status: 503, error: 'bitget_credentials_not_configured' };
  }
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return { ok: false, status: 503, error: endpoint.error };
  if (!(price > 0) || !Number.isFinite(price)) return { ok: false, status: 502, error: 'no_price_for_sizing' };
  fetchImpl = bitgetFetch(env, fetchImpl);

  const path = '/api/v2/mix/order/place-order';
  const leveragePath = '/api/v2/mix/account/set-leverage';
  const contractsUrl = `${endpoint.base}/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=${encodeURIComponent(order.symbol)}`;
  const contractsResponse = await fetchImpl(contractsUrl);
  const contractsData = await contractsResponse.json().catch(() => null);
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
  const stopLoss = priceToTick(price * (1 - (isLong ? 1 : -1) * order.slPercent / 100), pricePlace, contract.priceEndStep);
  const stopLossNumber = Number(stopLoss);
  if (!(stopLossNumber > 0) || (isLong ? stopLossNumber >= price : stopLossNumber <= price)) {
    return { ok: false, status: 422, error: 'bitget_structural_sl_invalid_at_price_precision' };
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
    clientOid: order.clientOrderId,
    presetStopSurplusPrice: takeProfit,
    presetStopLossPrice: stopLoss,
  };
  const protection = { stopLossPrice: stopLossNumber, protectionAccepted: true };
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
    if (maker.outcome === 'fallback') entry.clientOid = `${order.clientOrderId}${MARKET_SUFFIX}`;
  }
  const body = JSON.stringify(entry);
  const headers = await bitgetHeaders({ ...credentials, requestPath: path, body });
  const response = await fetchImpl(`${endpoint.base}${path}`, { method: 'POST', headers, body });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.code !== '00000' || !data.data?.orderId) {
    return { ok: false, status: 502, error: `bitget_order_rejected:${data?.code ?? response.status}` };
  }
  return { ok: true, exchangeOrderId: data.data.orderId, clientOrderId: data.data.clientOid || order.clientOrderId, ...protection };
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

  const requestedMode = body.requestedMode === 'demo' || body.requestedMode === 'live' ? body.requestedMode : undefined;
  const decision = resolveExecution(env, requestedMode, auth.uid);
  if (decision.denied) {
    log('order_live_denied', { uid: auth.uid, reason: decision.denied });
    return json({ ok: false, mode: decision.mode, error: decision.denied, message: decision.message }, decision.status, cors);
  }
  const mode = decision.mode;
  const limits = limitsFromEnv(env);
  const policy = riskPolicyFromEnv(env);
  // Demo removes strategy-quality and aggregate portfolio caps as hard blockers. Basic finite values,
  // valid direction, positive size and protective stop/target geometry remain mandatory.
  const validationLimits = mode === 'demo' ? {
    ...limits, maxCapitalUsd: 1e9, maxLeverage: 125, maxSlPercent: 100,
    maxOrderNotionalUsd: 1e9, minRewardToRisk: 0,
  } : limits;
  const v = validateOrder(body, validationLimits);
  if (!v.ok) {
    log('order_rejected_risk', { uid: auth.uid, errors: v.errors });
    return json({ ok: false, mode, error: v.errors.join('; '), message: v.errors.join('; ') }, 422, cors);
  }

  // App Auto loop vs server scheduler: one owner places live Gold orders on the scheduler's contracts.
  const goldOrder = isGoldAgentOrder(body);
  if (mode === 'live' && goldOrder && policy.goldOwner === 'server' && SERVER_GOLD_CONTRACTS.has(v.order.symbol)) {
    log('order_rejected_gold_owner', { uid: auth.uid, symbol: v.order.symbol, owner: policy.goldOwner });
    return json({ ok: false, mode, error: 'gold_execution_owned_by_server',
      message: 'Live Gold orders on this contract are placed by the server scheduler (GOLD_EXECUTION_OWNER=server).' }, 409, cors);
  }

  const automated = body.agentExecution === true || Boolean(body.strategyId);
  const isDayTrader = [body.agentId, body.botId, body.botName].some(value => String(value || "").trim().toLowerCase().replace(/[ -]+/g, "_").startsWith("day_"));
  if (isDayTrader && !isDayTraderSymbol(v.order.symbol)) {
    return json({ ok:false, mode, error:"day_trader_symbol_not_allowed", allowedSymbols:["BTCUSDT","SOLUSDT","SOPHUSDT","XRPUSDT","XAUTUSDT"], message:"Day Traders may trade BTC, SOL, SOPH, XRP and XAUT only." }, 422, cors);
  }
  if (automated && mode !== 'demo') {
    const session = String(body.session || '').toUpperCase();
    const x = body.sessionEvidence && typeof body.sessionEvidence === 'object' ? body.sessionEvidence : {};
    if (currentTradingSession(new Date()) !== session) return json({ ok:false, mode, error:"server_session_mismatch", message:"Automated order session does not match the server clock." }, 422, cors);
    // self_approve: the owner-controlled allow-list (UID) is the approval; per-strategy D1 rows are not required.
    const selfApprove = policy.governance === 'self_approve';
    const approvalLabelValid = mode === 'live' ? body.strategyApproval === 'live_approved' : ['paper_approved','live_approved'].includes(body.strategyApproval);
    const metadataComplete = selfApprove
      ? Boolean(body.strategyId)
      : Boolean(body.strategyId && body.strategyVersion && /^[a-f0-9]{64}$/i.test(String(body.holdoutFingerprint || '')) && approvalLabelValid);
    if (!['NEW_YORK','LONDON'].includes(session) || !metadataComplete) {
      return json({ ok: false, mode, error: 'strategy_approval_metadata_missing', message: 'Automated orders require a session, version, sealed holdout fingerprint and mode-appropriate approval label.' }, 403, cors);
    }
    // Automated orders are accepted only during the London and New York execution windows.
    const observedAt = Number(x.observedAtMs);
    if (!Number.isFinite(observedAt) || Math.abs(Date.now() - observedAt) > 60_000) {
      return json({ ok: false, mode, error: 'session_evidence_stale', message: 'Automated orders require session evidence observed within the last 60 seconds.' }, 422, cors);
    }
    const intelligence = await marketIntelligence(env);
    if (intelligence.oracleMarketContext?.status !== 'ok') return json({ ok: false, mode, error: 'twelve_data_market_context_unavailable' }, 503, cors);
    if (mode === 'live' && selfApprove) {
      log('order_live_self_approved', { uid: auth.uid, session, strategyId: body.strategyId });
    } else if (mode === 'live') {
      if (!env.LEDGER_DB?.prepare) return json({ ok: false, mode, error: 'strategy_approval_store_unavailable' }, 503, cors);
      const validation = await env.LEDGER_DB.prepare("SELECT score FROM strategy_experiments WHERE uid=?1 AND session=?2 AND strategy_id=?3 AND strategy_version=?4 AND holdout_fingerprint=?5 AND status='approve_paper' AND score>=80 ORDER BY created_at DESC LIMIT 1").bind(auth.uid,session,body.strategyId,body.strategyVersion,body.holdoutFingerprint).first();
      if (!validation) return json({ ok: false, mode, error: 'session_strategy_not_validated' }, 403, cors);
      const rejected = await env.LEDGER_DB.prepare("SELECT 1 AS blocked FROM strategy_rejections WHERE uid=?1 AND session=?2 AND strategy_id=?3 AND strategy_version=?4 AND holdout_fingerprint=?5 LIMIT 1").bind(auth.uid,session,body.strategyId,body.strategyVersion,body.holdoutFingerprint).first();
      if (rejected) return json({ ok:false, mode, error:'strategy_permanently_rejected' }, 403, cors);
      const approval = await env.LEDGER_DB.prepare("SELECT approved FROM live_strategy_approvals WHERE uid=?1 AND session=?2 AND strategy_id=?3 AND strategy_version=?4 AND holdout_fingerprint=?5 AND approved=1 AND (expires_at IS NULL OR expires_at>?6) LIMIT 1").bind(auth.uid,session,body.strategyId,body.strategyVersion,body.holdoutFingerprint,Date.now()).first();
      if (!approval) return json({ ok: false, mode, error: 'live_strategy_governance_approval_missing' }, 403, cors);
    }
    const gate = evaluateSessionSetup(session, {
      ...x,
      setupType: x.setupType || body.setupType,
      direction: String(v.order.side || "").toLowerCase(),
      strategyApproval: selfApprove && mode === 'live' ? 'live_approved' : body.strategyApproval,
      evidenceFamilies: body.evidenceFamilies || {},
      riskApproved: v.ok,
      marketDataFresh: x.marketDataFresh === true,
      highImpactEventBlocked: intelligence.highImpactEventBlocked
    });
    if (!gate.allowed) {
      log('order_rejected_session_policy', { uid: auth.uid, session, strategyId: body.strategyId, reasons: gate.reasons });
      return json({ ok: false, mode, error: 'session_strategy_gate_failed', reasons: gate.reasons, message: 'Automated order failed server-side session and risk validation.' }, 422, cors);
    }
  }
  if (mode === 'demo') {
    if (v.order.exchange !== 'bitget') return json({ ok:false, mode, error:'unsupported_exchange', message:'Demo currently mirrors the Bitget USDT-futures market.' },400,cors);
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

  // Trading is restricted to Bitget. The Bybit adapter is kept but no live order can reach it.
  if (v.order.exchange !== 'bitget') {
    return json({ ok: false, mode, error: 'unsupported_exchange', message: 'Live trading is restricted to Bitget.' }, 400, cors);
  }

  // The server independently verifies existing account exposure; client-side SafetyGate is not trusted as authority.
  // Advisory mode tolerates an unavailable position list for exposure purposes, but Gold orders still need it
  // so that a second position on the same contract is never opened.
  const account = await fetchLivePositions(v.order.exchange, env);
  if (!account.ok && (policy.portfolio !== 'advisory' || goldOrder)) {
    return json({ ok: false, mode, error: account.error, message: 'Unable to verify current exchange positions; live order was not sent.' }, 503, cors);
  }
  if (goldOrder && account.ok && account.positions.some((p) => p.symbol === v.order.symbol && Number(p.size) > 0)) {
    log('order_rejected_gold_duplicate_position', { uid: auth.uid, symbol: v.order.symbol });
    return json({ ok: false, mode, error: 'contract_already_has_open_position', message: 'This contract already has an open position; Gold allows one position per contract.' }, 409, cors);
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
    if (v.order.exchange === 'bybit') {
      const endpoint = resolveBybitBaseUrl(env.BYBIT_BASE_URL);
      if (!endpoint.ok) return json({ ok: false, mode, error: endpoint.error, message: 'Live execution requires a trusted HTTPS Bybit endpoint.' }, 503, cors);
      const tRes = await fetch(`${endpoint.base}/v5/market/tickers?category=linear&symbol=${encodeURIComponent(v.order.symbol)}`);
      const tBody = await tRes.json().catch(() => null);
      price = Number(tBody?.result?.list?.[0]?.lastPrice);
      if (!tRes.ok || !(price > 0)) return json({ ok: false, mode, error: 'bybit_ticker_unavailable', message: 'Unable to obtain a valid Bybit futures price.' }, 502, cors);
      const r = await placeBybitLiveOrder(v.order, env, fetch, price);
      log('order_live', { uid: auth.uid, exchange: 'bybit', symbol: v.order.symbol, ok: r.ok });
      if (!r.ok) return json({ ok: false, mode, error: r.error, message: r.error }, r.status, cors);
      return json({ ok: true, mode, exchangeOrderId: r.exchangeOrderId, stopLossPrice: r.stopLossPrice, protectionAccepted: r.protectionAccepted,
        message: 'Bybit entry accepted with exchange-attached structural stop-loss and take-profit.' }, 200, cors);
    }

    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return json({ ok: false, mode, error: endpoint.error, message: endpoint.error }, 503, cors);
    const tickerUrl = `${endpoint.base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(v.order.symbol)}`;
    const tickerResponse = await bitgetFetch(env, fetch)(tickerUrl);
    const tickerData = await tickerResponse.json().catch(() => null);
    price = Number((Array.isArray(tickerData?.data) ? tickerData.data[0] : tickerData?.data)?.lastPr);
    if (!tickerResponse.ok || tickerData?.code !== '00000' || !(price > 0)) {
      return json({ ok: false, mode, error: 'bitget_ticker_unavailable', message: 'Unable to obtain a valid Bitget USDT futures price.' }, 502, cors);
    }
    const r = await placeBitgetLiveOrder(v.order, env, fetch, price);
    log('order_live', { uid: auth.uid, exchange: 'bitget', symbol: v.order.symbol, ok: r.ok });
    if (!r.ok) return json({ ok: false, mode, error: r.error, message: r.error }, r.status, cors);
    return json({ ok: true, mode, exchangeOrderId: r.exchangeOrderId, stopLossPrice: r.stopLossPrice, protectionAccepted: r.protectionAccepted,
      message: 'Bitget entry accepted with exchange-attached structural stop-loss and take-profit.' }, 200, cors);
  } catch (e) {
    log('order_live_failed', { uid: auth.uid, exchange: v.order.exchange, message: String(e.message || e) });
    return json({ ok: false, mode, error: 'exchange_unreachable', message: 'exchange_unreachable' }, 502, cors);
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
