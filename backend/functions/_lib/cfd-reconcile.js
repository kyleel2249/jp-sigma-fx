// Settles Forex CFD orders whose outcome is unknown. It only ever reads Bitget's order history: an order is never re-sent.
import { bitgetCfdRequest } from './bitget-cfd.js';
import { recordOutcome, ledgerBound } from './ledger.js';

/** An order absent from history is only declared not placed after this long, to allow for the history lagging. */
export const NOT_FOUND_AFTER_MS = 5 * 60_000;
const LOOK_BEHIND_MS = 10_000;
const LOOK_AHEAD_MS = 10 * 60_000;
const UNRESOLVED_LOOKBACK_MS = 24 * 60 * 60_000;

const parse = (text) => { try { return JSON.parse(text || '{}') || {}; } catch { return {}; } };
const settled = (state, detail, exchangeOrderId = null) => ({ state, detail, exchangeOrderId });

/** True unless the history row positively says it is a different order. */
function compatible(row, order) {
  const symbol = String(row.symbol || '').toUpperCase();
  if (symbol && symbol !== order.symbol.toUpperCase()) return false;
  const side = String(row.side || '').toLowerCase();
  if (side && side !== (order.side === 'LONG' ? 'buy' : 'sell')) return false;
  const qty = Number(row.qty);
  if (Number.isFinite(qty) && qty > 0 && order.qty > 0 && Math.abs(qty - order.qty) > 1e-9) return false;
  return true;
}
/** True when the row states both the same side and the same size. */
function identified(row, order) {
  return String(row.side || '') !== '' && Number(row.qty) > 0 && order.qty > 0 && compatible(row, order);
}

export async function findCfdLedgerRow(env, uid, clientOrderId) {
  if (!ledgerBound(env)) return null;
  return env.LEDGER_DB.prepare("SELECT * FROM order_ledger WHERE uid = ?1 AND client_order_id = ?2 AND exchange = 'bitget-cfd'")
    .bind(uid, clientOrderId).first();
}

export async function reconcileCfdOrder(env, uid, record, { request = bitgetCfdRequest, now = Date.now() } = {}) {
  if (record.status === 'accepted') return settled('accepted', 'recorded_as_accepted', record.exchange_order_id);
  if (record.status === 'rejected' || record.status === 'failed') return settled('rejected', record.error || 'recorded_as_rejected');
  if (record.status === 'simulated') return settled('simulated', 'simulated_order');

  const order = { symbol: record.symbol, side: record.side, qty: Number(parse(record.details_json).qty) || 0 };
  const createdAt = Number(record.created_at);
  const query = new URLSearchParams({
    symbol: record.symbol, startTime: String(createdAt - LOOK_BEHIND_MS), endTime: String(Math.min(now + 5000, createdAt + LOOK_AHEAD_MS)), limit: '100',
  });
  const history = await request(env, '/api/v3/cfd/trade/history-order?' + query.toString());
  if (!history.ok || !Array.isArray(history.payload?.data?.list)) return settled('ambiguous', 'order_history_unavailable');
  const rows = history.payload.data.list;

  const requestId = String(parse(record.result_json).exchangeRequestId || '');
  let match = requestId ? rows.find((r) => String(r.trxId || '') === requestId) : null;
  if (!match) {
    // Orders already accounted for by another ledger entry cannot be this one.
    const claimed = await env.LEDGER_DB.prepare(
      "SELECT exchange_order_id FROM order_ledger WHERE uid = ?1 AND exchange = 'bitget-cfd' AND client_order_id != ?2 AND exchange_order_id IS NOT NULL AND created_at >= ?3")
      .bind(uid, record.client_order_id, createdAt - LOOK_AHEAD_MS).all();
    const taken = new Set((claimed.results || []).map((r) => String(r.exchange_order_id)));
    const candidates = rows.filter((r) => !taken.has(String(r.orderId || r.trxId || '')) && compatible(r, order));
    if (candidates.length === 1 && identified(candidates[0], order)) match = candidates[0];
    else if (candidates.length > 0) return settled('ambiguous', 'history_match_not_unique');
  }
  if (match) {
    const exchangeOrderId = String(match.orderId || match.trxId || '');
    await recordOutcome(env, uid, record.client_order_id, {
      status: 'accepted', mode: 'live', httpStatus: 200, exchangeOrderId, exchangeRequestId: requestId || String(match.trxId || ''),
      exchangeOrderStatus: match.status || null, filledQty: match.cumExecQty || null, reconciled: true,
    }, now);
    return settled('accepted', 'found_in_order_history', exchangeOrderId);
  }
  // Bitget returned a transaction id, so it did receive the order: absence here is never treated as "not placed".
  if (requestId || now - createdAt < NOT_FOUND_AFTER_MS) return settled('ambiguous', 'not_in_history_yet');
  await recordOutcome(env, uid, record.client_order_id,
    { status: 'rejected', mode: 'live', error: 'not_found_in_exchange_history', reconciled: true }, now);
  return settled('rejected', 'not_found_in_exchange_history');
}

/** The first earlier Live order on this symbol that still cannot be settled, or null when a new order is safe to consider. */
export async function unresolvedCfdOrder(env, uid, symbol, clientOrderId, options = {}) {
  if (!ledgerBound(env)) return null;
  const now = options.now ?? Date.now();
  const found = await env.LEDGER_DB.prepare(
    `SELECT * FROM order_ledger WHERE uid = ?1 AND exchange = 'bitget-cfd' AND symbol = ?2 AND client_order_id != ?3
     AND requested_mode = 'live' AND status IN ('pending','ambiguous') AND created_at >= ?4 ORDER BY created_at DESC LIMIT 5`)
    .bind(uid, symbol, clientOrderId, now - UNRESOLVED_LOOKBACK_MS).all();
  for (const record of found.results || []) {
    const result = await reconcileCfdOrder(env, uid, record, options);
    if (result.state === 'ambiguous') return { clientOrderId: record.client_order_id, detail: result.detail };
  }
  return null;
}
