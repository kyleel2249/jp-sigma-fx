import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';

const BYBIT = 'https://api.bybit.com';
const BITGET = 'https://api.bitget.com';

async function bybitInstruments(fetchImpl) {
  const symbols = new Set();
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const url = new URL('/v5/market/instruments-info', BYBIT);
    url.searchParams.set('category', 'linear');
    url.searchParams.set('limit', '1000');
    if (cursor) url.searchParams.set('cursor', cursor);
    const res = await fetchImpl(url.toString(), { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!res.ok) throw new Error('bybit_upstream_error');
    const body = await res.json();
    if (body?.retCode !== 0 || !Array.isArray(body.result?.list)) throw new Error('bybit_unexpected_response');
    for (const item of body.result.list) {
      if (item.status === 'Trading' && item.quoteCoin === 'USDT' && item.settleCoin === 'USDT' && /^[A-Z0-9]{3,20}$/.test(item.symbol || '')) symbols.add(item.symbol);
    }
    cursor = body.result.nextPageCursor || '';
    if (!cursor) break;
  }
  return [...symbols].sort();
}

async function bitgetInstruments(fetchImpl) {
  const url = new URL('/api/v2/mix/market/contracts', BITGET);
  url.searchParams.set('productType', 'USDT-FUTURES');
  const res = await fetchImpl(url.toString(), { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!res.ok) throw new Error('bitget_upstream_error');
  const body = await res.json();
  if (body?.code !== '00000' || !Array.isArray(body.data)) throw new Error('bitget_unexpected_response');
  return [...new Set(body.data
    .filter(x => x.symbolStatus === 'normal' && x.quoteCoin === 'USDT' && x.symbol?.endsWith('USDT'))
    .map(x => x.symbol)
    .filter(s => /^[A-Z0-9]{3,20}$/.test(s)))].sort();
}

export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`i:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const exchange = (new URL(request.url).searchParams.get('exchange') || '').toLowerCase();
  if (!['bybit', 'bitget'].includes(exchange)) return error(400, 'exchange must be bybit or bitget');
  try {
    const symbols = exchange === 'bybit' ? await bybitInstruments(fetch) : await bitgetInstruments(fetch);
    return new Response(JSON.stringify({ ok: true, exchange, category: 'USDT perpetual', count: symbols.length, symbols }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', ...cors },
    });
  } catch (e) {
    log('instruments_failed', { exchange, message: String(e?.message || e) });
    return error(502, 'instrument_catalog_unavailable');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
