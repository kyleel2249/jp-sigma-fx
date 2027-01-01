import { clientKey, corsHeaders, error, json, rateLimit } from '../../../_lib/http.js';
import { requireUser } from '../../../_lib/auth.js';
import { closeAllDemoPositions } from '../../../_lib/demo-execution.js';
import { fetchDemoQuotes } from '../../../_lib/demo-quotes.js';

/** Closes every open Demo position in one request, with one quote per symbol fetched in parallel. */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`demo-close-all:${clientKey(request)}`, 10, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!env.LEDGER_DB) return json({ ok: false, mode: 'demo', error: 'demo_ledger_not_bound' }, 503, cors);
  try {
    const open = (await env.LEDGER_DB.prepare("SELECT position_id, symbol FROM demo_positions WHERE uid = ? AND status = 'OPEN'").bind(auth.uid).all())?.results || [];
    const quotes = await fetchDemoQuotes(open);
    const result = await closeAllDemoPositions({ db: env.LEDGER_DB, uid: auth.uid, positions: open, quotes, env, now: Date.now() });
    return json(result, 200, cors);
  } catch { return json({ ok: false, mode: 'demo', error: 'demo_close_failed' }, 503, cors); }
}

export function onRequestOptions({ request, env }) { return new Response(null, { status: 204, headers: corsHeaders(request, env) }); }
