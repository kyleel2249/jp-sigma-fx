import { bitgetCfdRequest, cfdSymbolCategory } from './bitget-cfd.js';

// Bitget UTA CFD position endpoints (field names follow Bitget's published v3 CFD schema, as mirrored by the
// sieblyio/bitget-api SDK types): GET /api/v3/cfd/trade/current-positions returns data[] rows of
// {positionId, symbol, side, qty, openPrice, takeProfit?, stopLoss?, interest, unrealizedPnl, totalProfit};
// POST /api/v3/cfd/trade/close-positions takes {positionId, qty}.
const POSITIONS_PATH = '/api/v3/cfd/trade/current-positions';
const CLOSE_PATH = '/api/v3/cfd/trade/close-positions';

const finite = (v) => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) ? n : null; };
const positive = (v) => { const n = finite(v); return n !== null && n > 0 ? n : null; };

/** One current-positions row in the app's shape, or null when the row cannot be trusted. buy = LONG, sell = SHORT. */
export function normaliseCfdPosition(row) {
  const symbol = String(row?.symbol || '').trim();
  const positionId = String(row?.positionId || '').trim();
  const side = String(row?.side || '').trim().toLowerCase();
  const qty = positive(row?.qty);
  if (!symbol || !positionId || qty === null || !['buy', 'sell'].includes(side)) return null;
  return {
    positionId, symbol, symbolCategory: cfdSymbolCategory({ symbol }), side: side === 'buy' ? 'LONG' : 'SHORT',
    qty, rawQty: String(row.qty).trim(), openPrice: positive(row.openPrice),
    takeProfit: positive(row.takeProfit), stopLoss: positive(row.stopLoss),
    unrealizedPnl: finite(row.unrealizedPnl), totalProfit: finite(row.totalProfit), interest: finite(row.interest),
  };
}

/** The account's open CFD positions, or {ok:false,...} when Bitget could not be read. Read-only. */
export async function listCfdPositions(env, { fetchImpl = fetch } = {}) {
  const result = await bitgetCfdRequest(env, POSITIONS_PATH, { fetchImpl });
  if (!result.ok) return result;
  const data = result.payload?.data;
  if (!Array.isArray(data)) return { ok: false, status: 502, error: 'bitget_cfd_positions_unavailable' };
  const positions = data.map(normaliseCfdPosition);
  // A row that cannot be understood is reported, never silently dropped: the account might hold a position the app cannot show.
  const unreadable = positions.filter((p) => p === null).length;
  return { ok: true, positions: positions.filter(Boolean), unreadable };
}

/** A close request the server will act on, or null. qty is optional: omitted means the whole position. */
export function validateCfdClose(body) {
  const symbol = String(body?.symbol || '').trim();
  const positionId = String(body?.positionId || '').trim();
  if (!/^[A-Za-z]{6}(?:\.[A-Za-z0-9]{1,6})?$/.test(symbol) || !/^[A-Za-z0-9_-]{1,40}$/.test(positionId)) return null;
  let qty = null;
  if (body?.qty !== undefined && body?.qty !== null && body?.qty !== '') {
    qty = String(body.qty).trim();
    if (!/^\d+(\.\d+)?$/.test(qty) || !(Number(qty) > 0)) return null;
  }
  return { symbol, positionId, qty };
}

/**
 * Closes one CFD position (or part of it) at market with a single request. The position must exist on the account with the
 * exact symbol and id, and the quantity may not exceed it. A timeout or 5xx on the close is reported as ambiguous and never
 * retried; the position list is read again afterwards so the answer says what Bitget now holds.
 */
export async function closeCfdPosition(env, order, { fetchImpl = fetch } = {}) {
  const before = await listCfdPositions(env, { fetchImpl });
  if (!before.ok) return { ok: false, status: before.status || 503, error: before.error || 'bitget_cfd_positions_unavailable' };
  const held = before.positions.find((p) => p.positionId === order.positionId && p.symbol === order.symbol);
  if (!held) return { ok: false, status: 409, error: 'cfd_position_not_found' };
  const qty = order.qty ?? held.rawQty;
  if (Number(qty) > held.qty * (1 + 1e-9)) return { ok: false, status: 422, error: 'close_qty_exceeds_position' };
  const sent = await bitgetCfdRequest(env, CLOSE_PATH, {
    method: 'POST', body: JSON.stringify({ positionId: order.positionId, qty: String(qty) }), fetchImpl,
  });
  if (!sent.ok) {
    return { ok: false, status: sent.status || 502, error: sent.error, ambiguous: sent.error === 'bitget_cfd_write_outcome_unknown' };
  }
  const after = await listCfdPositions(env, { fetchImpl });
  if (!after.ok) return { ok: true, reconciled: false, symbol: order.symbol, positionId: order.positionId, requestedQty: String(qty) };
  const still = after.positions.find((p) => p.positionId === order.positionId);
  return {
    ok: true, reconciled: true, symbol: order.symbol, positionId: order.positionId, requestedQty: String(qty),
    remainingQty: still ? still.qty : 0, fullyClosed: !still,
  };
}
