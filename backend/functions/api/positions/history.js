import { clientKey, corsHeaders, error, json, log, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { bitgetHeaders } from '../../_lib/sign.js';
import { resolveBitgetBaseUrl, resolveExecution } from '../orders.js';
import { bitgetFetch } from '../../_lib/bitget.js';

const finiteNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Normalises Bitget v2 history-position. netProfit is the exchange-reported realised net figure; never substitute gross PnL. */
export function normalizeBitgetClosedPositions(payload) {
  const list = payload && payload.code === '00000' && payload.data && Array.isArray(payload.data.list) ? payload.data.list : null;
  if (!list) return null;
  return list.map((p) => ({
    symbol: String(p.symbol || ''),
    side: p.holdSide === 'long' ? 'LONG' : p.holdSide === 'short' ? 'SHORT' : '',
    openAvgPrice: finiteNumber(p.openAvgPrice),
    closeAvgPrice: finiteNumber(p.closeAvgPrice),
    pnl: finiteNumber(p.pnl),
    // Bitget's netProfit includes exchange deductions. If absent/unparseable, return null rather than mislabel gross PnL as net.
    netProfit: finiteNumber(p.netProfit),
    netProfitVerified: finiteNumber(p.netProfit) !== null,
    openedAt: Number(p.ctime),
    closedAt: Number(p.utime),
  })).filter((p) => p.symbol && p.side);
}

/** Closed Bitget USDT-futures positions with realised PnL, so the Critic can learn from Live results. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`ph:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);

  const decision = resolveExecution(env, 'live', auth.uid);
  if (decision.denied) return json({ ok: false, error: decision.denied, message: decision.message }, decision.status, cors);

  const url = new URL(request.url);
  const exchange = (url.searchParams.get('exchange') || 'bitget').toLowerCase();
  if (exchange !== 'bitget') return json({ ok: false, error: 'unsupported_exchange', message: 'Only Bitget is supported.' }, 400, cors);
  const symbol = url.searchParams.get('symbol') || '';
  // Without a symbol, every closed USDT-futures position of the account is returned.
  if (symbol && !/^[A-Z0-9]{3,20}$/.test(symbol)) return json({ ok: false, error: 'invalid_symbol' }, 400, cors);
  const startTime = Math.floor(Number(url.searchParams.get('startTime')));
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) {
    return json({ ok: false, error: 'bitget_credentials_not_configured' }, 503, cors);
  }

  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return json({ ok: false, error: endpoint.error }, 503, cors);

  const requestPath = `/api/v2/mix/position/history-position?productType=USDT-FUTURES&limit=${symbol ? 20 : 100}` +
    (symbol ? `&symbol=${symbol}` : '') +
    (Number.isFinite(startTime) && startTime > 0 ? `&startTime=${startTime}` : '');
  try {
    const headers = await bitgetHeaders({
      apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY,
      passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath,
    });
    const response = await bitgetFetch(env)(`${endpoint.base}${requestPath}`, { headers });
    const payload = await response.json().catch(() => null);
    const closed = normalizeBitgetClosedPositions(payload);
    if (!response.ok || !closed) return json({ ok: false, error: 'bitget_closed_positions_unavailable' }, 502, cors);
    return json({ ok: true, closed }, 200, cors);
  } catch (e) {
    log('closed_positions_failed', { uid: auth.uid, message: String(e.message || e) });
    return json({ ok: false, error: 'exchange_unreachable' }, 502, cors);
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
