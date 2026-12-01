import { clientKey, corsHeaders, error, json, log, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { limitsFromEnv, validateOrder } from '../_lib/risk.js';
import { bybitHeaders, bitgetHeaders } from '../_lib/sign.js';

/** Returns "live" only when BOTH flags are explicitly set; anything else is paper. */
export function tradingMode(env, requestedMode) {
  if (requestedMode === 'demo') return 'demo';
  if (requestedMode === 'live') return env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper';
  return env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper';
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

export async function placeBybitLiveOrder(order, env, fetchImpl = fetch, price) {
  if (!env.BYBIT_API_KEY || !env.BYBIT_API_SECRET) return { ok: false, status: 503, error: 'bybit_credentials_not_configured' };
  const endpoint = resolveBybitBaseUrl(env.BYBIT_BASE_URL);
  if (!endpoint.ok) return { ok: false, status: 503, error: endpoint.error };
  const base = endpoint.base;
  // Market order sized from capital*leverage notional / last price; TP/SL attached as price triggers.
  if (!(price > 0)) return { ok: false, status: 502, error: 'no_price_for_sizing' };
  const qty = ((order.capitalUsd * order.leverage) / price).toFixed(4);
  const isLong = order.side === 'LONG';
  const tp = (price * (1 + (isLong ? 1 : -1) * (order.tpPercent / 100))).toFixed(4);
  const sl = (price * (1 + (isLong ? -1 : 1) * (order.slPercent / 100))).toFixed(4);
  const body = JSON.stringify({
    category: 'linear',
    symbol: order.symbol,
    side: isLong ? 'Buy' : 'Sell',
    orderType: 'Market',
    qty,
    takeProfit: tp,
    stopLoss: sl,
    orderLinkId: order.clientOrderId, // exchange-side idempotency key
  });
  const headers = await bybitHeaders({ apiKey: env.BYBIT_API_KEY, apiSecret: env.BYBIT_API_SECRET, body });
  const res = await fetchImpl(`${base}/v5/order/create`, { method: 'POST', headers, body });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.retCode !== 0) {
    return { ok: false, status: 502, error: `bybit_rejected:${data ? data.retCode : res.status}` };
  }
  return { ok: true, exchangeOrderId: data.result && data.result.orderId };
}


export function resolveBitgetBaseUrl(value = 'https://api.bitget.com') {
  let parsed;
  try { parsed = new URL(value); } catch { return { ok: false, error: 'invalid_bitget_base_url' }; }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.bitget.com') {
    return { ok: false, error: 'untrusted_bitget_base_url' };
  }
  return { ok: true, base: parsed.origin };
}

/** Places a USDT-margined Bitget v2 futures market order with exchange-side preset TP/SL. */
export async function placeBitgetLiveOrder(order, env, fetchImpl = fetch, price) {
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) {
    return { ok: false, status: 503, error: 'bitget_credentials_not_configured' };
  }
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return { ok: false, status: 503, error: endpoint.error };
  if (!(price > 0) || !Number.isFinite(price)) return { ok: false, status: 502, error: 'no_price_for_sizing' };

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
  const rawSize = (order.capitalUsd * order.leverage) / price;
  const multiplier = Number(contract.sizeMultiplier);
  const volumePlace = Number(contract.volumePlace);
  if (!(rawSize > 0) || !(multiplier > 0) || !Number.isInteger(volumePlace) || volumePlace < 0 || volumePlace > 12) {
    return { ok: false, status: 422, error: 'bitget_contract_size_rules_invalid' };
  }
  const roundedSize = Math.floor((rawSize + Number.EPSILON) / multiplier) * multiplier;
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
  const takeProfit = (price * (1 + (isLong ? 1 : -1) * order.tpPercent / 100)).toFixed(pricePlace);
  const stopLoss = (price * (1 + (isLong ? -1 : 1) * order.slPercent / 100)).toFixed(pricePlace);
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

  const body = JSON.stringify({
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
  });
  const headers = await bitgetHeaders({ ...credentials, requestPath: path, body });
  const response = await fetchImpl(`${endpoint.base}${path}`, { method: 'POST', headers, body });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.code !== '00000' || !data.data?.orderId) {
    return { ok: false, status: 502, error: `bitget_order_rejected:${data?.code ?? response.status}` };
  }
  return { ok: true, exchangeOrderId: data.data.orderId, clientOrderId: data.data.clientOid || order.clientOrderId };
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

  const v = validateOrder(body, limitsFromEnv(env));
  if (!v.ok) {
    log('order_rejected_risk', { uid: auth.uid, errors: v.errors });
    return json({ ok: false, mode: tradingMode(env), error: v.errors.join('; '), message: v.errors.join('; ') }, 422, cors);
  }

  const requestedMode = body.requestedMode === 'demo' || body.requestedMode === 'live' ? body.requestedMode : undefined;
  const mode = tradingMode(env, requestedMode);
  if (requestedMode === 'live' && mode !== 'live') {
    return json({ ok: false, mode: 'live', error: 'live_execution_not_enabled', message: 'Live mode is not enabled by the server. Demo remains available.' }, 403, cors);
  }
  if (mode === 'demo' || mode === 'paper') {
    log('order_paper', { uid: auth.uid, symbol: v.order.symbol, side: v.order.side });
    return json({
      ok: true, mode, exchangeOrderId: null,
      message: mode === 'demo' ? 'Demo mode: order simulated; nothing was sent to an exchange.' : 'Paper mode: order validated and simulated; nothing was sent to an exchange.',
    }, 200, cors);
  }

  if (!['bybit', 'bitget'].includes(v.order.exchange)) {
    return json({ ok: false, mode, error: 'unsupported_exchange', message: 'Unsupported live exchange.' }, 400, cors);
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
      return json({ ok: true, mode, exchangeOrderId: r.exchangeOrderId, message: 'Bybit order accepted by exchange.' }, 200, cors);
    }

    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return json({ ok: false, mode, error: endpoint.error, message: endpoint.error }, 503, cors);
    const tickerUrl = `${endpoint.base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(v.order.symbol)}`;
    const tickerResponse = await fetch(tickerUrl);
    const tickerData = await tickerResponse.json().catch(() => null);
    price = Number(tickerData?.data?.lastPr);
    if (!tickerResponse.ok || tickerData?.code !== '00000' || !(price > 0)) {
      return json({ ok: false, mode, error: 'bitget_ticker_unavailable', message: 'Unable to obtain a valid Bitget USDT futures price.' }, 502, cors);
    }
    const r = await placeBitgetLiveOrder(v.order, env, fetch, price);
    log('order_live', { uid: auth.uid, exchange: 'bitget', symbol: v.order.symbol, ok: r.ok });
    if (!r.ok) return json({ ok: false, mode, error: r.error, message: r.error }, r.status, cors);
    return json({ ok: true, mode, exchangeOrderId: r.exchangeOrderId, message: 'Bitget USDT futures order accepted by exchange.' }, 200, cors);
  } catch (e) {
    log('order_live_failed', { uid: auth.uid, exchange: v.order.exchange, message: String(e.message || e) });
    return json({ ok: false, mode, error: 'exchange_unreachable', message: 'exchange_unreachable' }, 502, cors);
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
