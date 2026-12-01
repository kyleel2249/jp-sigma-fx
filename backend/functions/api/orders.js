import { clientKey, corsHeaders, error, json, log, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { limitsFromEnv, validateOrder } from '../_lib/risk.js';
import { bybitHeaders } from '../_lib/sign.js';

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

  if (v.order.exchange !== 'bybit') {
    return json({ ok: false, mode, error: 'live_execution_not_implemented_for_exchange', message: 'Live execution is implemented for Bybit only.' }, 501, cors);
  }

  try {
    const endpoint = resolveBybitBaseUrl(env.BYBIT_BASE_URL);
    if (!endpoint.ok) return json({ ok: false, mode, error: endpoint.error, message: 'Live execution requires an explicit trusted HTTPS Bybit production or testnet endpoint.' }, 503, cors);
    const base = endpoint.base;
    const tRes = await fetch(`${base}/v5/market/tickers?category=linear&symbol=${v.order.symbol}`);
    const tBody = await tRes.json();
    const price = Number(tBody && tBody.result && tBody.result.list && tBody.result.list[0] && tBody.result.list[0].lastPrice);
    const r = await placeBybitLiveOrder(v.order, env, fetch, price);
    log('order_live', { uid: auth.uid, symbol: v.order.symbol, ok: r.ok });
    if (!r.ok) return json({ ok: false, mode, error: r.error, message: r.error }, r.status, cors);
    return json({ ok: true, mode, exchangeOrderId: r.exchangeOrderId, message: 'Order accepted by exchange.' }, 200, cors);
  } catch (e) {
    log('order_live_failed', { uid: auth.uid, message: String(e.message || e) });
    return json({ ok: false, mode, error: 'exchange_unreachable', message: 'exchange_unreachable' }, 502, cors);
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
