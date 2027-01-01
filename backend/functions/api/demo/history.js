import { clientKey, corsHeaders, error, json, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { setDemoHistory } from '../../_lib/demo-execution.js';

/** Reset or restore the Demo history shown to the user. Body: { action: clear | restore } */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`demo-history:${clientKey(request)}`, 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (env.DEMO_ENABLED === 'false') return json({ ok: false, mode: 'demo', error: 'demo_execution_disabled' }, 403, cors);
  if (!env.LEDGER_DB) return json({ ok: false, mode: 'demo', error: 'demo_ledger_not_bound' }, 503, cors);
  let body; try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const result = await setDemoHistory({ db: env.LEDGER_DB, uid: auth.uid, action: body?.action, now: Date.now() });
  return json(result, result.ok ? 200 : (result.status || 422), cors);
}

export function onRequestOptions({ request, env }) { return new Response(null, { status: 204, headers: corsHeaders(request, env) }); }
