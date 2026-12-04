import { bitgetFetch } from '../../_lib/bitget.js';
import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import { normalizeBitgetInstruments, normalizeBybitInstruments } from '../../_lib/instruments.js';

const MAX_BYBIT_PAGES = 6;

function bybitBase(env) {
  const v = String(env.BYBIT_PUBLIC_BASE_URL || '');
  return v.startsWith('https://') ? v.replace(/\/+$/, '') : 'https://api.bybit.com';
}

/** GET /api/market/instruments?exchange=bybit|bitget : every tradable USDT perpetual with its contract rules. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`i:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const exchange = (new URL(request.url).searchParams.get('exchange') || '').toLowerCase();
  if (!['bybit', 'bitget'].includes(exchange)) return error(400, 'exchange must be bybit or bitget');

  try {
    let instruments = [];
    if (exchange === 'bybit') {
      let cursor = null;
      for (let page = 0; page < MAX_BYBIT_PAGES; page += 1) {
        const url = `${bybitBase(env)}/v5/market/instruments-info?category=linear&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const res = await fetch(url, { cf: { cacheTtl: 300, cacheEverything: true } });
        if (!res.ok) return error(502, 'upstream_error');
        const parsed = normalizeBybitInstruments(await res.json().catch(() => null));
        if (!parsed) return error(502, 'upstream_unexpected_response');
        instruments = instruments.concat(parsed.instruments);
        cursor = parsed.nextCursor;
        if (!cursor) break;
      }
    } else {
      const res = await bitgetFetch(env)('https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES', { cf: { cacheTtl: 300, cacheEverything: true } });
      if (!res.ok) return error(502, 'upstream_error');
      const parsed = normalizeBitgetInstruments(await res.json().catch(() => null));
      if (!parsed) return error(502, 'upstream_unexpected_response');
      instruments = parsed.instruments;
    }
    return new Response(JSON.stringify({ ok: true, exchange, count: instruments.length, instruments }), {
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
