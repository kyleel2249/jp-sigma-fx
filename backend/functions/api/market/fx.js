import { corsHeaders, error, rateLimit, clientKey } from '../../_lib/http.js';
import { FX_INTERVALS, canonicalFxPair, getFxCandles } from '../../_lib/fx-feed.js';
import { isFxMarketOpen } from '../../_lib/fx-market-hours.js';

/**
 * GET /api/market/fx?pair=AUDUSD&interval=15m&limit=400   (any pair of two ISO currencies: AUDUSD, AUD/CAD, AUDCAD.s, ...)
 * Validated, closed FX candles from the approved provider chain (the second leg of the synthetic retest crosses).
 * 200 with candles, or 503 { status:'data_unavailable', attempts } so callers can tell missing data from a quiet market.
 */
export async function onRequestGet({ request, env, fetchImpl }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`fx:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const p = new URL(request.url).searchParams;
  const pair = canonicalFxPair(p.get('pair'));
  const interval = p.get('interval') || '15m';
  const limit = Math.min(Math.max(parseInt(p.get('limit') || '400', 10) || 400, 1), 5000);
  if (!pair) return error(400, 'pair must be two different ISO currencies, e.g. EURUSD, AUD/CAD or AUDCAD.s');
  if (!FX_INTERVALS[interval]) return error(400, `interval must be one of ${Object.keys(FX_INTERVALS).join(',')}`);
  const result = await getFxCandles(env, pair, interval, { limit, ...(fetchImpl ? { fetchImpl } : {}) });
  const marketOpen = isFxMarketOpen();
  const body = JSON.stringify(result.ok
    ? { ok: true, pair, interval, provider: result.provider, marketOpen, lastBarAt: result.lastBarAt,
      servedFromLastGood: Boolean(result.servedFromLastGood), candles: result.candles, attempts: result.attempts }
    : { ok: false, status: result.status, pair, interval, marketOpen, attempts: result.attempts });
  const headers = { 'content-type': 'application/json', 'cache-control': result.ok ? 'public, max-age=15' : 'no-store', ...cors };
  if (!result.ok && result.retryInMs) headers['retry-after'] = String(Math.ceil(result.retryInMs / 1000));
  return new Response(body, { status: result.ok ? 200 : 503, headers });
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
