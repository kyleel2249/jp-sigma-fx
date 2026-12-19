import { requireUser } from '../../_lib/auth.js';
import { corsHeaders, json, rateLimit, clientKey } from '../../_lib/http.js';

/** Legacy CFD execution is retired. New entries are accepted only by /api/orders using the GBPUSD MTF strategy. */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit('fxcfd:' + clientKey(request), 12, 60_000)) return json({ ok:false, error:'rate_limited' }, 429, cors);
  const auth = await requireUser(request, env);
  if (auth.error) return json({ ok:false, error:auth.error }, 401, cors);
  return json({
    ok:false, mode:'live', error:'instrument_not_in_dedicated_perpetual_universe',
    message:'JP SIGMA FX accepts new entries only on the GBPUSDUSDT Bitget perpetual through GBPUSD Multi-Timeframe Strategy.'
  }, 403, cors);
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status:204, headers:corsHeaders(request, env) });
}
