import { clientKey, corsHeaders, error, json, log, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { validateCfdClose, closeCfdPosition } from '../../_lib/bitget-cfd-positions.js';
import { listCfdPositionsWithNet } from '../../_lib/bitget-cfd-net.js';
import { resolveExecution } from '../orders.js';

/**
 * GET /api/positions/cfd : the account's open Bitget UTA forex CFD positions, each with gross, estimated costs and net result,
 * its take-profit and the net result at that take-profit, plus a portfolio summary. Read-only.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`cfdp:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit(`cfdpu:${auth.uid}`, 20, 60_000)) return error(429, 'rate_limited');
  const result = await listCfdPositionsWithNet(env);
  if (!result.ok) return json({ ok: false, error: result.error }, result.status || 502, cors);
  return json({ ok: true, exchange: 'bitget-cfd', positions: result.positions, summary: result.summary, unreadable: result.unreadable,
    instrumentsAvailable: result.instrumentsAvailable, asOf: Date.now() }, 200, cors);
}

/**
 * POST /api/positions/cfd : closes one CFD position at market. Body {symbol, positionId, qty?}. Same Live authorisation as every
 * other Live order; the close request is sent once and an unknown outcome is never retried.
 */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`cfdc:${clientKey(request)}`, 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!rateLimit(`cfdcu:${auth.uid}`, 10, 60_000)) return error(429, 'rate_limited');
  const decision = resolveExecution(env, 'live', auth.uid);
  if (decision.denied) return json({ ok: false, error: decision.denied }, decision.status, cors);
  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const order = validateCfdClose(body);
  if (!order) return error(400, 'invalid_cfd_close_request');
  try {
    const result = await closeCfdPosition(env, order);
    log('cfd_position_close', { uid: auth.uid, symbol: order.symbol, positionId: order.positionId, ok: result.ok, ambiguous: result.ambiguous === true });
    if (!result.ok) return json({ ok: false, error: result.error, ambiguous: result.ambiguous === true }, result.status || 502, cors);
    const { ok, ...rest } = result;
    return json({ ok: true, exchange: 'bitget-cfd', ...rest }, 200, cors);
  } catch (e) {
    log('cfd_position_close_failed', { uid: auth.uid, message: String(e.message || e) });
    return json({ ok: false, error: 'cfd_close_outcome_unknown', ambiguous: true }, 502, cors);
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
