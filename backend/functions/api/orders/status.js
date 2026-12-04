import { clientKey, corsHeaders, error, json, log, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { bitgetHeaders, bybitHeaders } from '../../_lib/sign.js';
import { makerWaitMs, MARKET_SUFFIX } from '../../_lib/maker.js';
import { isValidSymbol } from '../../_lib/exchanges.js';
import { resolveBitgetBaseUrl, resolveBybitBaseUrl } from '../orders.js';
import { bitgetFetch } from '../../_lib/bitget.js';

const CLIENT_ID = /^[A-Za-z0-9_-]{8,50}$/;

/**
 * GET /api/orders/status?exchange=&symbol=&clientOrderId= : did the order with this idempotency key reach the exchange?
 * The app calls this to reconcile an order whose response was lost, so that it is never submitted twice.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`os:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  const q = new URL(request.url).searchParams;
  const exchange = (q.get('exchange') || '').toLowerCase();
  const symbol = q.get('symbol') || '';
  const clientOrderId = q.get('clientOrderId') || '';
  if (!['bybit', 'bitget'].includes(exchange)) return error(400, 'exchange must be bybit or bitget');
  if (!isValidSymbol(symbol)) return error(400, 'invalid symbol');
  if (!CLIENT_ID.test(clientOrderId)) return error(400, 'invalid clientOrderId');

  try {
    if (exchange === 'bybit') {
      if (!env.BYBIT_API_KEY || !env.BYBIT_API_SECRET) return error(503, 'bybit_credentials_not_configured');
      const endpoint = resolveBybitBaseUrl(env.BYBIT_BASE_URL);
      if (!endpoint.ok) return error(503, endpoint.error);
      for (const path of ['/v5/order/realtime', '/v5/order/history']) {
        const query = `category=linear&symbol=${symbol}&orderLinkId=${clientOrderId}`;
        const headers = await bybitHeaders({ apiKey: env.BYBIT_API_KEY, apiSecret: env.BYBIT_API_SECRET, body: query });
        const res = await fetch(`${endpoint.base}${path}?${query}`, { headers });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || data.retCode !== 0) return error(502, 'bybit_order_lookup_failed');
        const item = Array.isArray(data.result?.list) ? data.result.list[0] : null;
        if (item) {
          return json({ ok: true, found: true, status: String(item.orderStatus || ''), exchangeOrderId: item.orderId || null, avgPrice: Number(item.avgPrice) || null }, 200, cors);
        }
      }
      return json({ ok: true, found: false }, 200, cors);
    }

    if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return error(503, 'bitget_credentials_not_configured');
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return error(503, endpoint.error);
    const lookup = async (id) => {
      const requestPath = `/api/v2/mix/order/detail?symbol=${symbol}&productType=USDT-FUTURES&clientOid=${id}`;
      const headers = await bitgetHeaders({
        apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY, passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath,
      });
      const res = await bitgetFetch(env)(`${endpoint.base}${requestPath}`, { headers });
      const data = await res.json().catch(() => null);
      if (data && data.code === '00000' && data.data && data.data.orderId) {
        const state = String(data.data.state || '');
        const partly = state.startsWith('cancel') && Number(data.data.baseVolume) > 0;
        return { found: true, status: partly ? 'partially_filled' : state, exchangeOrderId: data.data.orderId, avgPrice: Number(data.data.priceAvg) || null };
      }
      if (data && /not\s*exist|not\s*found/i.test(String(data.msg || ''))) return { found: false };
      return null;
    };
    let result = await lookup(clientOrderId);
    // A post-only entry that fell back to market lives under the suffixed id.
    if (result && makerWaitMs(env) > 0 && clientOrderId.length < 50 && (!result.found || result.status.startsWith('cancel'))) {
      const fallback = await lookup(`${clientOrderId}${MARKET_SUFFIX}`);
      result = !fallback ? null : fallback.found ? fallback : result;
    }
    if (result) return json({ ok: true, ...result }, 200, cors);
    return error(502, 'bitget_order_lookup_failed');
  } catch (e) {
    log('order_status_failed', { uid: auth.uid, exchange, message: String(e.message || e) });
    return error(502, 'exchange_unreachable');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
