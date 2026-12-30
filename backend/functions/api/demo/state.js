import { clientKey, corsHeaders, error, json, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { demoSnapshot } from '../../_lib/demo-execution.js';

export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`demo-state:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!env.LEDGER_DB) return json({ ok: false, mode: 'demo', error: 'demo_ledger_not_bound' }, 503, cors);
  try { return json(await demoSnapshot({ db: env.LEDGER_DB, uid: auth.uid }), 200, cors); }
  catch { return json({ ok: false, mode: 'demo', error: 'demo_ledger_unavailable' }, 503, cors); }
}

export function onRequestOptions({ request, env }) { return new Response(null, { status: 204, headers: corsHeaders(request, env) }); }