import { corsHeaders, rateLimit, clientKey } from '../../_lib/http.js';

/** Retired third-party spot-FX feed. Live MTF candles are sourced only from Bitget GBPUSDUSDT USDT-FUTURES. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit('fx:' + clientKey(request), 60, 60_000)) {
    return new Response(JSON.stringify({ ok:false, error:'rate_limited' }), { status:429, headers:{ 'content-type':'application/json', ...cors } });
  }
  return new Response(JSON.stringify({
    ok:false, error:'spot_fx_provider_retired',
    message:'Spot-FX provider feeds are retired. Use Bitget GBPUSDUSDT USDT-FUTURES candles for the MTF strategy.'
  }), { status:410, headers:{ 'content-type':'application/json', 'cache-control':'no-store', ...cors } });
}
export function onRequestOptions({ request, env }) {
  return new Response(null, { status:204, headers:corsHeaders(request, env) });
}
