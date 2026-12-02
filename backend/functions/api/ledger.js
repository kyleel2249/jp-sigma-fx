import { clientKey, corsHeaders, error, json, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { listOrders } from '../_lib/ledger.js';

/** GET /api/ledger?limit=50&before=<id> : the signed-in user's own order history, newest first. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`l:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  const url = new URL(request.url);
  const result = await listOrders(env, auth.uid, { limit: url.searchParams.get('limit'), before: url.searchParams.get('before') });
  if (!result.ok) return json({ ok: false, error: result.error }, result.error === 'ledger_not_configured' ? 503 : 502, cors);
  return json(result, 200, cors);
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
