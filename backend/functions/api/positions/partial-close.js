import { clientKey, corsHeaders, error, json, log, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { bitgetHeaders } from '../../_lib/sign.js';
import { normalizeBitgetPositions } from '../../_lib/positions.js';
import { resolveBitgetBaseUrl, resolveExecution } from '../orders.js';
import { bitgetFetch } from '../../_lib/bitget.js';

const POSITIONS = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
const PLACE = '/api/v2/mix/order/place-order';

export function validatePartialClose(body) {
  const symbol = String(body?.symbol || '');
  const side = String(body?.side || '');
  const size = String(body?.size || '');
  const clientOrderId = String(body?.clientOrderId || '');
  if (String(body?.exchange || '').toLowerCase() !== 'bitget') return null;
  if (!/^[A-Z0-9]{3,20}$/.test(symbol) || !['LONG', 'SHORT'].includes(side)) return null;
  if (!/^\d+(\.\d+)?$/.test(size) || !(Number(size) > 0) || !/^[A-Za-z0-9_-]{8,50}$/.test(clientOrderId)) return null;
  return { symbol, side, size, clientOrderId, full: body?.full === true };
}

/** Sends one reduce-only market close. Hedge mode first, then one-way mode when the account rejects the hedge form. */
export async function closeBitgetPart(order, env, fetchImpl = fetch) {
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return { ok: false, status: 503, error: endpoint.error };
  fetchImpl = bitgetFetch(env, fetchImpl);
  const credentials = { apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY, passphrase: env.BITGET_API_PASSPHRASE };
  const readHeaders = await bitgetHeaders({ ...credentials, method: 'GET', requestPath: POSITIONS });
  const read = await fetchImpl(`${endpoint.base}${POSITIONS}`, { headers: readHeaders });
  const positions = normalizeBitgetPositions(await read.json().catch(() => null));
  if (!read.ok || !positions) return { ok: false, status: 502, error: 'bitget_positions_unavailable' };
  const open = positions.find((p) => p.symbol === order.symbol && p.side === order.side);
  // A partial close must leave part of the position open; a full close (exit or unprotected position) may take it all.
  const enough = open && (order.full ? Number(open.size) >= Number(order.size) : Number(open.size) > Number(order.size));
  if (!enough) return { ok: false, status: 409, error: 'position_not_found_or_too_small' };
  const long = order.side === 'LONG';
  const base = {
    productType: 'USDT-FUTURES', symbol: order.symbol, marginMode: 'crossed', marginCoin: 'USDT',
    size: order.size, orderType: 'market', clientOid: order.clientOrderId,
  };
  const forms = [
    { ...base, side: long ? 'buy' : 'sell', tradeSide: 'close' },
    { ...base, side: long ? 'sell' : 'buy', reduceOnly: 'YES' },
  ];
  let code = 'unknown';
  for (const form of forms) {
    const body = JSON.stringify(form);
    const headers = await bitgetHeaders({ ...credentials, requestPath: PLACE, body });
    const response = await fetchImpl(`${endpoint.base}${PLACE}`, { method: 'POST', headers, body });
    const data = await response.json().catch(() => null);
    if (!data || response.status >= 500) return { ok: false, status: 502, error: 'partial_close_outcome_unknown' };
    if (data.code === '00000') return { ok: true, exchangeOrderId: data.data?.orderId || null };
    code = data.code;
    if (!(data.code === '40774' || /unilateral/i.test(String(data.msg || '')))) break;
  }
  return { ok: false, status: 422, error: `bitget_partial_close_rejected:${code}` };
}

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`pc:${clientKey(request)}`, 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  const decision = resolveExecution(env, 'live', auth.uid);
  if (decision.denied) return json({ ok: false, error: decision.denied }, decision.status, cors);
  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const order = validatePartialClose(body);
  if (!order) return error(400, 'invalid_partial_close_request');
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return error(503, 'bitget_credentials_not_configured');
  try {
    const result = await closeBitgetPart(order, env);
    log('partial_close', { uid: auth.uid, symbol: order.symbol, ok: result.ok });
    return result.ok
      ? json({ ok: true, exchangeOrderId: result.exchangeOrderId }, 200, cors)
      : json({ ok: false, error: result.error }, result.status, cors);
  } catch (e) {
    log('partial_close_failed', { uid: auth.uid, message: String(e.message || e) });
    return error(502, 'partial_close_outcome_unknown');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
