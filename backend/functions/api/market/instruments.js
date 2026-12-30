import { bitgetFetch } from '../../_lib/bitget.js';
import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import { normalizeBitgetInstruments } from '../../_lib/instruments.js';
import { isListedForexPerpetual } from '../../_lib/forex-market.js';

/**
 * GET /api/market/instruments?exchange=bitget : the approved forex and gold USDT perpetuals with their contract rules.
 * JP SIGMA FX lists approved forex and gold contracts; crypto and tokenised gold are not returned.
 * Forex CFDs are listed by /api/market/forex-instruments.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`i:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const exchange = (new URL(request.url).searchParams.get('exchange') || '').toLowerCase();
  if (exchange !== 'bitget') return error(400, 'exchange must be bitget');

  try {
    const res = await bitgetFetch(env)('https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES', { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!res.ok) return error(502, 'upstream_error');
    const parsed = normalizeBitgetInstruments(await res.json().catch(() => null));
    if (!parsed) return error(502, 'upstream_unexpected_response');
    const instruments = parsed.instruments.filter((item) => isListedForexPerpetual(item.symbol));
    const symbols = instruments.map((item) => item.symbol);
    return new Response(JSON.stringify({
      ok: true, exchange, policy: 'forex_and_gold', count: instruments.length, catalogueCount: parsed.instruments.length,
      symbols, forexPerpetuals: symbols, instruments,
    }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60', ...cors },
    });
  } catch (e) {
    log('instruments_failed', { exchange, message: String(e.message || e) });
    return error(502, 'upstream_unreachable');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
