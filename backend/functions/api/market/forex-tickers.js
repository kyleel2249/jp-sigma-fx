import { corsHeaders, rateLimit, clientKey } from '../../_lib/http.js';

/** Legacy Bitget CFD ticker endpoint retired; all execution pricing comes from the USDT-perpetual market. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit('fxct:' + clientKey(request), 60, 60_000)) {
    return new Response(JSON.stringify({ ok:false, error:'rate_limited' }), { status:429, headers:{ 'content-type':'application/json', ...cors } });
  }
  return new Response(JSON.stringify({
    ok:false, error:'forex_cfd_tickers_retired',
    message:'CFD tickers are retired. Use the GBPUSDUSDT Bitget USDT-FUTURES ticker.'
  }), { status:410, headers:{ 'content-type':'application/json', 'cache-control':'no-store', ...cors } });
}
export function onRequestOptions({ request, env }) {
  return new Response(null, { status:204, headers:corsHeaders(request, env) });
}
