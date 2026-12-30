import { stopLossEnabled } from '../_lib/stop-policy.js';
import { clientKey, corsHeaders, error, json, log, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { bitgetHeaders } from '../_lib/sign.js';
import { normalizeBitgetPositions } from '../_lib/positions.js';
import { resolveBitgetBaseUrl } from './orders.js';
import { bitgetFetch } from '../_lib/bitget.js';

/**
 * GET /api/positions?exchange=bitget : the server account's open USDT perpetual positions, including whether an
 * exchange-side stop-loss and take-profit are attached. Used by the app to reconcile after a backend reconnect.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`p:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit(`pu:${auth.uid}`, 20, 60_000)) return error(429, 'rate_limited');
  const exchange = (new URL(request.url).searchParams.get('exchange') || '').toLowerCase();
  if (exchange !== 'bitget') return error(400, 'exchange must be bitget');

  try {
    if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return error(503, 'bitget_credentials_not_configured');
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return error(503, endpoint.error);
    const requestPath = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
    const headers = await bitgetHeaders({
      apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY, passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath,
    });
    const res = await bitgetFetch(env)(`${endpoint.base}${requestPath}`, { headers });
    const positions = normalizeBitgetPositions(await res.json().catch(() => null));
    if (!res.ok || !positions) return error(502, 'bitget_positions_unavailable');
    return json({ ok: true, exchange, positions }, 200, cors);
  } catch (e) {
    log('positions_failed', { uid: auth.uid, exchange, message: String(e.message || e) });
    return error(502, 'exchange_unreachable');
  }
}


// Fees 0.12 + slippage 0.05 + spread 0.02 + funding buffer 0.01; keep in sync with TakeProfitLadder.ROUND_TRIP_PCT.
const ROUND_TRIP_PCT = 0.20;
const NET_PROFIT_MARGIN_PCT = 0.03;
const MIN_NET_PROFIT_PCT = ROUND_TRIP_PCT + NET_PROFIT_MARGIN_PCT;

/**
 * Trailing profit stop-loss. The stop attached at entry trails: once it exists, any move that TIGHTENS it and stays behind
 * the mark is allowed (risk shrinks first, then profit is locked). It can never loosen. When the position has no stop at
 * all, a new trailing stop must already lock net profit after round-trip costs (a missing structural stop is restored
 * through the separate protective path).
 */
export function trailingProfitStopLossAllowed(side, stopLoss, position) {
  if (!position || !(position.markPrice > 0) || !(stopLoss > 0)) return false;
  const long = side === 'LONG';
  const behindMark = long ? stopLoss < position.markPrice : stopLoss > position.markPrice;
  if (!behindMark) return false;
  if (!(position.entryPrice > 0) || !Number.isFinite(position.entryPrice)) return false;
  // Every user-managed TPSL update must lock estimated round-trip costs plus a tick/rounding margin.
  // Tightening an existing loss-side structural stop remains the separate protective-stop responsibility,
  // not a profit TPSL update.
  const needed = position.entryPrice * (MIN_NET_PROFIT_PCT / 100) - position.entryPrice * 1e-9;
  const locksNetProfit = long ? stopLoss - position.entryPrice >= needed : position.entryPrice - stopLoss >= needed;
  if (!locksNetProfit) return false;
  if (position.stopLoss > 0) return long ? stopLoss > position.stopLoss : stopLoss < position.stopLoss;
  return true;
}

// Backward-compatible export for existing clients/tests; behavior remains TPSL profit-only.
export const trailingStopAllowed = trailingProfitStopLossAllowed;

/** The structural stop for a position the exchange shows without one: loss side, behind the mark, within 20% of entry. */
export function protectiveStopAllowed(side, stopLoss, position) {
  if (!position || !(position.markPrice > 0) || !(position.entryPrice > 0) || !(stopLoss > 0)) return false;
  if (position.stopLoss > 0) return false;
  const long = side === 'LONG';
  const behindMark = long ? stopLoss < position.markPrice : stopLoss > position.markPrice;
  const distance = long ? position.entryPrice - stopLoss : stopLoss - position.entryPrice;
  return behindMark && distance > 0 && distance <= position.entryPrice * 0.2;
}

/**
 * POST /api/positions/tpsl : moves the trailing profit stop-loss (the stop attached at entry), tightening only.
 * Requires an authenticated user and a position that already exists on the configured server account.
 */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  // Older app builds still repair a missing stop through this route and market-close the position after three refusals.
  // A harmless success keeps them from closing take-profit-only positions; nothing is sent to the exchange.
  if (!stopLossEnabled(env)) return json({ ok: true, placed: false, reason: 'stop_losses_disabled' }, 200, cors);
  if (!rateLimit(`pt:${clientKey(request)}`, 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit(`ptu:${auth.uid}`, 20, 60_000)) return error(429, 'rate_limited');
  try {
    const body = await request.json();
    const exchange = String(body.exchange || '').toLowerCase();
    const symbol = String(body.symbol || '');
    const side = String(body.side || '');
    const stopLoss = Number(body.stopLoss);
    const allowed = body.protective === true ? protectiveStopAllowed : trailingProfitStopLossAllowed;
    if (exchange !== 'bitget' || !/^[A-Z0-9]{3,20}$/.test(symbol) ||
        !['LONG', 'SHORT'].includes(side) || !(stopLoss > 0) || !Number.isFinite(stopLoss)) {
      return error(400, 'invalid_tpsl_request');
    }
    if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return error(503, 'bitget_credentials_not_configured');
    const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
    if (!endpoint.ok) return error(503, endpoint.error);
    const getPath = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
    const getHeaders = await bitgetHeaders({ apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY,
      passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath: getPath });
    const currentRes = await bitgetFetch(env)(`${endpoint.base}${getPath}`, { headers: getHeaders });
    const current = normalizeBitgetPositions(await currentRes.json().catch(() => null));
    const p = current?.find(x => x.symbol === symbol && x.side === side);
    if (!currentRes.ok || !p) return error(409, 'position_not_found_or_unverified');
    if (!allowed(side, stopLoss, p)) return error(409, 'trailing_stop_must_tighten_and_remain_behind_mark');
    const path = '/api/v2/mix/order/place-tpsl-order';
    const payload = JSON.stringify({ productType: 'USDT-FUTURES', symbol, marginCoin: 'USDT',
      planType: 'pos_loss', holdSide: side.toLowerCase(), triggerPrice: String(stopLoss),
      triggerType: 'mark_price', executePrice: '0', clientOid: 'tpsl_' + crypto.randomUUID().replaceAll('-', '').slice(0, 24) });
    const headers = await bitgetHeaders({ apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY,
      passphrase: env.BITGET_API_PASSPHRASE, method: 'POST', requestPath: path, body: payload });
    const res = await bitgetFetch(env)(`${endpoint.base}${path}`, { method: 'POST', headers, body: payload });
    const result = await res.json().catch(() => null);
    if (!res.ok || result?.code !== '00000') return error(502, 'bitget_tpsl_update_failed');
    return json({ ok: true, exchange, symbol, side, stopLoss }, 200, cors);
  } catch (e) {
    log('tpsl_update_failed', { message: String(e.message || e) });
    return error(502, 'trailing_stop_update_failed');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
