import { corsHeaders, rateLimit, clientKey } from '../../_lib/http.js';

/** Legacy Bitget CFD candle endpoint retired; the product trades only GBPUSDUSDT USDT-FUTURES. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit('fxc:' + clientKey(request), 60, 60_000)) {
    return new Response(JSON.stringify({ ok:false, error:'rate_limited' }), { status:429, headers:{ 'content-type':'application/json', ...cors } });
  }
  return new Response(JSON.stringify({
    ok:false, error:'forex_cfd_feed_retired',
    message:'CFD candles are retired. The MTF strategy reads GBPUSDUSDT Bitget USDT-FUTURES candles only.'
  }), { status:410, headers:{ 'content-type':'application/json', 'cache-control':'no-store', ...cors } });
}
export function onRequestOptions({ request, env }) {
  return new Response(null, { status:204, headers:corsHeaders(request, env) });
}
