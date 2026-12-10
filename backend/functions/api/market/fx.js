import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { FX_INTERVALS, FX_PAIRS, getFxCandles } from '../../_lib/fx-feed.js';

/**
 * GET /api/market/fx?pair=AUDUSD&interval=15m&limit=400
 * Validated, closed FX candles from the approved provider chain (the second leg of the synthetic retest crosses).
 * 200 with candles, or 503 { status:'data_unavailable', attempts } so callers can tell missing data from a quiet market.
 */
export async function onRequestGet({ request, env, fetchImpl }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`fx:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const p = new URL(request.url).searchParams;
  const pair = String(p.get('pair') || '').toUpperCase();
  const interval = p.get('interval') || '15m';
  const limit = Math.min(Math.max(parseInt(p.get('limit') || '400', 10) || 400, 1), 5000);
  if (!FX_PAIRS[pair]) return error(400, `pair must be one of ${Object.keys(FX_PAIRS).join(',')}`);
  if (!FX_INTERVALS[interval]) return error(400, `interval must be one of ${Object.keys(FX_INTERVALS).join(',')}`);
  const result = await getFxCandles(env, pair, interval, { limit, ...(fetchImpl ? { fetchImpl } : {}) });
  const body = JSON.stringify(result.ok
    ? { ok: true, pair, interval, provider: result.provider, candles: result.candles, attempts: result.attempts }
    : { ok: false, status: result.status, pair, interval, attempts: result.attempts });
  return new Response(body, { status: result.ok ? 200 : 503, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=30', ...cors } });
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
