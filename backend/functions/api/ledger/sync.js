import { clientKey, corsHeaders, error, json, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { ledgerBound, recordIntent, recordOutcome } from '../../_lib/ledger.js';
import { STATUS, loadRun, newRun, saveRun, setStage, stopAfter } from '../../_lib/execution-verification.js';

/** An order the phone sent itself. Only Bitget can confirm it, which the next verification pass asks. */
async function registerDirect(env, uid, order) {
  if (await loadRun(env, uid, order.clientOrderId)) return;
  const now = Date.now();
  const run = newRun({ uid, clientOrderId: order.clientOrderId, symbol: order.symbol, side: order.side, origin: 'phone_direct' }, now);
  for (const stage of ['MARKET_DATA', 'SIGNAL', 'STRATEGY_VALIDATION']) {
    setStage(run.stages, stage, STATUS.NOT_OBSERVED, 'sent directly by the phone while the server was unreachable', null, now);
  }
  if (order.status === 'rejected') {
    setStage(run.stages, 'ORDER_SUBMISSION', STATUS.FAILED, 'the phone reports the order was rejected', null, now);
    stopAfter(run.stages, 'ORDER_SUBMISSION', now);
    run.open = false;
  }
  await saveRun(env, run, now);
}

const CLIENT_ID = /^[A-Za-z0-9_-]{8,50}$/;
const SYMBOL = /^[A-Z0-9]{3,20}$/;
const MAX_ORDERS = 50;

/** Validates one client-reported order; returns the sanitised order or null. */
export function sanitizeSyncedOrder(o) {
  if (!o || typeof o !== 'object') return null;
  const exchange = String(o.exchange || '').toLowerCase();
  const side = o.side === 'LONG' || o.side === 'SHORT' ? o.side : null;
  const nums = [o.capitalUsd, o.leverage, o.tpPercent, o.slPercent].map(Number);
  if (!CLIENT_ID.test(String(o.clientOrderId || '')) || !SYMBOL.test(String(o.symbol || '')) || !side) return null;
  if (exchange !== 'bitget' || nums.some((n) => !Number.isFinite(n) || n <= 0)) return null;
  return {
    clientOrderId: String(o.clientOrderId), exchange, symbol: String(o.symbol), side,
    capitalUsd: nums[0], leverage: nums[1], tpPercent: nums[2], slPercent: nums[3],
    exchangeOrderId: o.exchangeOrderId ? String(o.exchangeOrderId).slice(0, 80) : null,
    route: String(o.route || 'direct').replace(/[^a-z0-9_-]/gi, '').slice(0, 20) || 'direct',
    status: o.status === 'rejected' ? 'rejected' : 'accepted',
  };
}

/**
 * POST /api/ledger/sync { orders: [...] } : the app reports orders it executed directly on an exchange while this backend
 * was unreachable, so the audit trail stays complete after reconnecting. Idempotent on clientOrderId.
 */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`ls:${clientKey(request)}`, 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  if (!Array.isArray(body?.orders) || body.orders.length === 0 || body.orders.length > MAX_ORDERS) return error(400, 'orders must be 1-50 items');
  const orders = body.orders.map(sanitizeSyncedOrder).filter(Boolean);
  if (!ledgerBound(env)) return json({ ok: true, synced: 0, skipped: body.orders.length, ledger: 'not_bound' }, 200, cors);
  let synced = 0;
  for (const order of orders) {
    const recorded = await recordIntent(env, auth.uid, order, 'live');
    if (!recorded) continue;
    await recordOutcome(env, auth.uid, order.clientOrderId, {
      status: order.status, mode: 'live', httpStatus: 200, exchangeOrderId: order.exchangeOrderId, error: `route:${order.route}`,
    });
    await registerDirect(env, auth.uid, order);
    synced += 1;
  }
  return json({ ok: true, synced, skipped: body.orders.length - synced }, 200, cors);
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
