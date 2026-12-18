import { requireUser } from '../../_lib/auth.js';
import { corsHeaders, error, json, rateLimit, clientKey } from '../../_lib/http.js';
import { canonicalFxPair } from '../../_lib/fx-feed.js';
import { FOREX_STRATEGY_ID, validateForexSpotIntent, entryPolicy } from '../../_lib/forex-policy.js';

/**
 * Spot-FX entry route. Executable spot-FX trading needs an FX-capable broker, instrument rules and account
 * validation; none is integrated, so this route validates the intent and refuses to place any order. Forex
 * execution runs through /api/orders/forex-cfd (Bitget CFD).
 */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit('fxo:' + clientKey(request), 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit('fxou:' + auth.uid, 8, 60_000)) return error(429, 'rate_limited');

  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  const validated = validateForexSpotIntent(body, Date.now(), { open: entryPolicy(env) === 'open' });
  if (!validated.ok || !canonicalFxPair(symbol)) return json({ ok:false, error:validated.errors.join('; ') || 'unsupported_spot_fx_pair' }, 422, cors);
  return json({ ok:false, mode:'live', strategyId:FOREX_STRATEGY_ID, error:'forex_spot_live_broker_unavailable',
    message:'Spot FX execution is disabled until an FX-capable broker, instrument rules and account validation are integrated. Use the Forex CFD route.' }, 403, cors);
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status:204, headers:corsHeaders(request,env) });
}
