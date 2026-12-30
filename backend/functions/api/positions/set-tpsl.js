import { clientKey, corsHeaders, error, json, log, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { bitgetHeaders } from '../../_lib/sign.js';
import { normalizeBitgetPositions } from '../../_lib/positions.js';
import { resolveBitgetBaseUrl, resolveExecution } from '../orders.js';
import { bitgetFetch } from '../../_lib/bitget.js';

const POSITIONS = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
const PLACE = '/api/v2/mix/order/place-tpsl-order';
// Fees 0.12 + slippage 0.05 + spread 0.02 + funding buffer 0.01; keep in sync with TakeProfitLadder.ROUND_TRIP_PCT.
const ROUND_TRIP_PCT = 0.20;
const NET_PROFIT_MARGIN_PCT = 0.03;
const MIN_NET_PROFIT_PCT = ROUND_TRIP_PCT + NET_PROFIT_MARGIN_PCT;

export function validateSetTpsl(body) {
  const symbol = String(body?.symbol || '');
  const side = String(body?.side || '');
  const planType = String(body?.planType || '');
  const triggerPrice = String(body?.triggerPrice || '');
  if (String(body?.exchange || '').toLowerCase() !== 'bitget') return null;
  if (!/^[A-Z0-9]{3,20}$/.test(symbol) || !['LONG', 'SHORT'].includes(side)) return null;
  if (!['pos_profit', 'pos_loss'].includes(planType)) return null;
  if (!/^\d+(\.\d+)?$/.test(triggerPrice) || !(Number(triggerPrice) > 0)) return null;
  return { symbol, side, planType, triggerPrice };
}

/**
 * Only net-profit triggers are accepted: beyond the entry by more than the round-trip cost, with a stop behind the mark
 * and a take-profit ahead of it. This route can therefore never place a loss-side stop.
 */
export function netProfitTriggerAllowed(order, position) {
  if (!position || !(position.entryPrice > 0) || !(position.markPrice > 0)) return false;
  const dir = order.side === 'LONG' ? 1 : -1;
  const price = Number(order.triggerPrice);
  if (!(dir * (price - position.entryPrice) > position.entryPrice * (MIN_NET_PROFIT_PCT / 100))) return false;
  return order.planType === 'pos_loss' ? dir * (position.markPrice - price) > 0 : dir * (price - position.markPrice) > 0;
}

export async function placeNetProfitTpsl(order, env, fetchImpl = fetch) {
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return { ok: false, status: 503, error: endpoint.error };
  fetchImpl = bitgetFetch(env, fetchImpl);
  const credentials = { apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY, passphrase: env.BITGET_API_PASSPHRASE };
  const readHeaders = await bitgetHeaders({ ...credentials, method: 'GET', requestPath: POSITIONS });
  const read = await fetchImpl(`${endpoint.base}${POSITIONS}`, { headers: readHeaders });
  const positions = normalizeBitgetPositions(await read.json().catch(() => null));
  if (!read.ok || !positions) return { ok: false, status: 502, error: 'bitget_positions_unavailable' };
  const open = positions.find((p) => p.symbol === order.symbol && p.side === order.side);
  if (!open) return { ok: false, status: 409, error: 'position_not_found' };
  if (!netProfitTriggerAllowed(order, open)) return { ok: false, status: 409, error: 'trigger_not_in_net_profit' };
  let code = 'unknown';
  // Hedge mode names the position long/short; one-way mode names it buy/sell.
  for (const holdSide of order.side === 'LONG' ? ['long', 'buy'] : ['short', 'sell']) {
    const body = JSON.stringify({
      productType: 'USDT-FUTURES', symbol: order.symbol, marginCoin: 'USDT', planType: order.planType, holdSide,
      triggerPrice: order.triggerPrice, triggerType: 'mark_price', executePrice: '0',
      clientOid: 'tpsl_' + crypto.randomUUID().replaceAll('-', '').slice(0, 24),
    });
    const headers = await bitgetHeaders({ ...credentials, requestPath: PLACE, body });
    const response = await fetchImpl(`${endpoint.base}${PLACE}`, { method: 'POST', headers, body });
    const data = await response.json().catch(() => null);
    if (!data || response.status >= 500) return { ok: false, status: 502, error: 'tpsl_outcome_unknown' };
    if (data.code === '00000') return { ok: true };
    if (code === 'unknown') code = data.code;
  }
  return { ok: false, status: 422, error: `bitget_tpsl_rejected:${code}` };
}

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`st:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  const decision = resolveExecution(env, 'live', auth.uid);
  if (decision.denied) return json({ ok: false, error: decision.denied }, decision.status, cors);
  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const order = validateSetTpsl(body);
  if (!order) return error(400, 'invalid_tpsl_request');
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return error(503, 'bitget_credentials_not_configured');
  try {
    const result = await placeNetProfitTpsl(order, env);
    log('set_tpsl', { uid: auth.uid, symbol: order.symbol, planType: order.planType, ok: result.ok });
    return result.ok ? json({ ok: true }, 200, cors) : json({ ok: false, error: result.error }, result.status, cors);
  } catch (e) {
    log('set_tpsl_failed', { uid: auth.uid, message: String(e.message || e) });
    return error(502, 'tpsl_outcome_unknown');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
