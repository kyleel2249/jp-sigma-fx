import { clientKey, corsHeaders, json, log, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { resolveExecution } from '../orders.js';
import { findCfdLedgerRow, reconcileCfdOrder } from '../../_lib/cfd-reconcile.js';

/**
 * GET /api/orders/forex-cfd-status?clientOrderId= : did a Live Forex CFD order whose response was lost reach Bitget?
 * Read-only on the exchange; it settles the ledger entry and never submits anything.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`cfdos:${clientKey(request)}`, 30, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429, cors);
  const auth = await requireUser(request, env);
  if (auth.error) return json({ ok: false, error: auth.error }, 401, cors);
  const gate = resolveExecution(env, 'live', auth.uid);
  if (gate.denied) return json({ ok: false, error: gate.denied, message: gate.message }, gate.status, cors);
  const clientOrderId = new URL(request.url).searchParams.get('clientOrderId') || '';
  if (!/^[A-Za-z0-9-]{8,36}$/.test(clientOrderId)) return json({ ok: false, error: 'invalid clientOrderId' }, 400, cors);
  if (!env.LEDGER_DB) return json({ ok: false, error: 'ledger_not_configured' }, 503, cors);
  try {
    const record = await findCfdLedgerRow(env, auth.uid, clientOrderId);
    // No ledger entry means the server never got as far as sending it: the intent is written before the exchange call.
    if (!record) return json({ ok: true, state: 'not_recorded', exchangeOrderId: null }, 200, cors);
    return json({ ok: true, ...(await reconcileCfdOrder(env, auth.uid, record)) }, 200, cors);
  } catch (e) {
    log('cfd_order_status_failed', { uid: auth.uid, message: String(e?.message || e).slice(0, 200) });
    return json({ ok: false, error: 'cfd_order_status_unavailable' }, 503, cors);
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
