import { clientKey, corsHeaders, error, json, log, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { bitgetHeaders, bybitHeaders } from '../_lib/sign.js';
import { normalizeBitgetPositions, normalizeBybitPositions } from '../_lib/positions.js';
import { resolveBitgetBaseUrl, resolveBybitBaseUrl } from './orders.js';

/**
 * GET /api/positions?exchange=bybit|bitget : the server account's open USDT perpetual positions, including whether an
 * exchange-side stop-loss and take-profit are attached. Used by the app to reconcile after a backend reconnect.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`p:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit(`pu:${auth.uid}`, 20, 60_000)) return error(429, 'rate_limited');
  const exchange = (new URL(request.url).searchParams.get('exchange') || '').toLowerCase();
  if (!['bybit', 'bitget'].includes(exchange)) return error(400, 'exchange must be bybit or bitget');

  try {
    if (exchange === 'bybit') {
      if (!env.BYBIT_API_KEY || !env.BYBIT_API_SECRET) return error(503, 'bybit_credentials_not_configured');
      const endpoint = resolveBybitBaseUrl(env.BYBIT_BASE_URL);
      if (!endpoint.ok) return error(503, endpoint.error);
      const query = 'category=linear&settleCoin=USDT&limit=200';
      const headers = await bybitHeaders({ apiKey: env.BYBIT_API_KEY, apiSecret: env.BYBIT_API_SECRET, body: query });
      const res = await fetch(`${endpoint.base}/v5/position/list?${query}`, { headers });
      const positions = normalizeBybitPositions(await res.json().catch(() => null));
      if (!res.ok || !positions) return error(502, 'bybit_positions_unavailable');
      return json({ ok: true, exchange, positions }, 200, cors);
    }
    if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return error(503, 'bitget_credentials_not_configured');
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return error(503, endpoint.error);
    const requestPath = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
    const headers = await bitgetHeaders({
      apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY, passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath,
    });
    const res = await fetch(`${endpoint.base}${requestPath}`, { headers });
    const positions = normalizeBitgetPositions(await res.json().catch(() => null));
    if (!res.ok || !positions) return error(502, 'bitget_positions_unavailable');
    return json({ ok: true, exchange, positions }, 200, cors);
  } catch (e) {
    log('positions_failed', { uid: auth.uid, exchange, message: String(e.message || e) });
    return error(502, 'exchange_unreachable');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
