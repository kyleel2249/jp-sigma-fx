import { bitgetFetch } from '../../_lib/bitget.js';
import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import {
  bitgetHistoryKlinesUrl, bitgetKlinesUrl, isValidSymbol, normalizeBitgetKlines, supportedIntervals,
} from '../../_lib/exchanges.js';
import { FOREX_ONLY_ERROR, isListedForexPerpetual } from '../../_lib/forex-market.js';

/** Bitget USDT perpetual candles for approved FX and Gold contracts. Forex CFD candles: /api/market/forex-candles. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`k:${clientKey(request)}`, 120, 60_000)) return error(429, 'rate_limited');
  const p = new URL(request.url).searchParams;
  const exchange = (p.get('exchange') || '').toLowerCase();
  const symbol = p.get('symbol') || '';
  const interval = p.get('interval') || '1m';
  const limit = Math.min(Math.max(parseInt(p.get('limit') || '200', 10) || 200, 1), 1000);
  if (exchange !== 'bitget') return error(400, 'exchange must be bitget');
  if (!isValidSymbol(symbol)) return error(400, 'invalid symbol');
  if (!isListedForexPerpetual(symbol)) return error(400, FOREX_ONLY_ERROR);
  if (!supportedIntervals.includes(interval)) return error(400, `interval must be one of ${supportedIntervals.join(',')}`);

  // Optional: only candles that opened before this time (milliseconds), for backtest history.
  const endTime = p.has('endTime') ? Number(p.get('endTime')) : null;
  if (endTime !== null && !(Number.isSafeInteger(endTime) && endTime > 0)) return error(400, 'invalid endTime');

  try {
    const args = { symbol, interval, limit };
    const upstreamUrl = endTime === null ? bitgetKlinesUrl(args) : bitgetHistoryKlinesUrl({ ...args, endTime });
    const res = await bitgetFetch(env)(upstreamUrl, { cf: { cacheTtl: 2, cacheEverything: true } });
    if (!res.ok) return error(502, 'upstream_error');
    const body = await res.json();
    const candles = normalizeBitgetKlines(body);
    if (!candles) return error(502, 'upstream_unexpected_response');
    return new Response(JSON.stringify({ ok: true, exchange, symbol, interval, candles }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=2', ...cors },
    });
  } catch (e) {
    log('klines_failed', { exchange, message: String(e.message || e) });
    return error(502, 'upstream_unreachable');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
