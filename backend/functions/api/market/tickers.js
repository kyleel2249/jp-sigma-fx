import { bitgetFetch } from '../../_lib/bitget.js';
import { corsHeaders, error, json, rateLimit, clientKey, log } from '../../_lib/http.js';
import {
  bitgetTickersUrl, isValidSymbol, normalizeBitgetTickers,
} from '../../_lib/exchanges.js';

export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`t:${clientKey(request)}`, 120, 60_000)) return error(429, 'rate_limited');
  const url = new URL(request.url);
  const exchange = (url.searchParams.get('exchange') || '').toLowerCase();
  const symbol = url.searchParams.get('symbol');
  if (exchange !== 'bitget') return error(400, 'exchange must be bitget');
  if (symbol && !isValidSymbol(symbol)) return error(400, 'invalid symbol');

  try {
    const res = await bitgetFetch(env)(bitgetTickersUrl(), { cf: { cacheTtl: 2, cacheEverything: true } });
    if (!res.ok) return error(502, 'upstream_error');
    const body = await res.json();
    const list = normalizeBitgetTickers(body);
    if (!list) return error(502, 'upstream_unexpected_response');
    const tickers = symbol ? list.filter((t) => t.symbol === symbol) : list;
    return new Response(JSON.stringify({ ok: true, exchange, tickers }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=2', ...cors },
    });
  } catch (e) {
    log('tickers_failed', { exchange, message: String(e.message || e) });
    return error(502, 'upstream_unreachable');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
