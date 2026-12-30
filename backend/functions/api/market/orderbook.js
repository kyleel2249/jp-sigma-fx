import { bitgetFetch } from '../../_lib/bitget.js';
import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import {
  bitgetOrderbookUrl, isValidSymbol, normalizeBitgetOrderbook,
} from '../../_lib/exchanges.js';
import { FOREX_ONLY_ERROR, isListedForexPerpetual } from '../../_lib/forex-market.js';

// Public, read-only depth snapshot used by the Trade screen, for approved FX and Gold contracts. Never calls a signed endpoint.
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`o:${clientKey(request)}`, 120, 60_000)) return error(429, 'rate_limited');
  const p = new URL(request.url).searchParams;
  const exchange = (p.get('exchange') || '').toLowerCase();
  const symbol = p.get('symbol') || '';
  const limit = Math.min(Math.max(parseInt(p.get('limit') || '10', 10) || 10, 1), 50);
  if (exchange !== 'bitget') return error(400, 'exchange must be bitget');
  if (!isValidSymbol(symbol)) return error(400, 'invalid symbol');
  if (!isListedForexPerpetual(symbol)) return error(400, FOREX_ONLY_ERROR);

  try {
    const args = { symbol, limit };
    const upstreamUrl = bitgetOrderbookUrl(args);
    const res = await bitgetFetch(env)(upstreamUrl, { cf: { cacheTtl: 1, cacheEverything: true } });
    if (!res.ok) return error(502, 'upstream_error');
    const body = await res.json();
    const book = normalizeBitgetOrderbook(body);
    if (!book) return error(502, 'upstream_unexpected_response');
    return new Response(JSON.stringify({ ok: true, exchange, symbol, bids: book.bids.slice(0, limit), asks: book.asks.slice(0, limit) }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=1', ...cors },
    });
  } catch (e) {
    log('orderbook_failed', { exchange, message: String(e.message || e) });
    return error(502, 'upstream_unreachable');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
