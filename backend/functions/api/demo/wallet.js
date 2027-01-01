import { clientKey, corsHeaders, error, json, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { adjustDemoWallet } from '../../_lib/demo-execution.js';
import { fetchDemoQuotes } from '../../_lib/demo-quotes.js';

/** Edit or reset the virtual Demo wallet. Body: { action: set_balance | set_equity | reset, amountUsdt? } */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`demo-wallet:${clientKey(request)}`, 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (env.DEMO_ENABLED === 'false') return json({ ok: false, mode: 'demo', error: 'demo_execution_disabled' }, 403, cors);
  if (!env.LEDGER_DB) return json({ ok: false, mode: 'demo', error: 'demo_ledger_not_bound' }, 503, cors);
  let body; try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return error(400, 'invalid_body');
  try {
    let quotes;
    if (body.action === 'set_equity') {
      const open = await env.LEDGER_DB.prepare("SELECT symbol FROM demo_positions WHERE uid = ? AND status = 'OPEN'").bind(auth.uid).all();
      quotes = await fetchDemoQuotes(open?.results || []);
    }
    const result = await adjustDemoWallet({ db: env.LEDGER_DB, uid: auth.uid, action: body.action, amountUsdt: body.amountUsdt, quotes, env, now: Date.now() });
    return json(result, result.ok ? 200 : (result.status || 422), cors);
  } catch { return json({ ok: false, mode: 'demo', error: 'demo_wallet_change_failed' }, 503, cors); }
}

export function onRequestOptions({ request, env }) { return new Response(null, { status: 204, headers: corsHeaders(request, env) }); }
