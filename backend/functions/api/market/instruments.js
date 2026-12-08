import { bitgetFetch } from '../../_lib/bitget.js';
import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import { normalizeBitgetInstruments } from '../../_lib/instruments.js';\nimport { isForexBitgetPerpetual } from '../../_lib/forex-policy.js';

/** GET /api/market/instruments?exchange=bitget : USDT perpetuals with their contract rules (entries are limited elsewhere). */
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
    const { instruments } = parsed;
    const symbols = instruments.map((item) => item.symbol);\n    const forexPerpetuals = instruments.filter((item) => isForexBitgetPerpetual(item.symbol)).map((item) => item.symbol);\n    return new Response(JSON.stringify({ ok: true, exchange, count: instruments.length, symbols, forexPerpetuals, instruments }), {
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
