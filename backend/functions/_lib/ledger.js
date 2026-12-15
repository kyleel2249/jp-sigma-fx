// Order ledger on Cloudflare D1 (binding LEDGER_DB). Best-effort audit trail: every function here
// swallows storage errors so a ledger problem can never block, delay or duplicate an order.

const STATUSES = new Set(['pending', 'simulated', 'accepted', 'rejected', 'failed', 'ambiguous']);

export function ledgerBound(env) {
  return Boolean(env && env.LEDGER_DB && typeof env.LEDGER_DB.prepare === 'function');
}

/** Records the intent before the order is processed. A retry with the same clientOrderId bumps `attempts`. */
export async function recordIntent(env, uid, order, requestedMode, now = Date.now()) {
  if (!ledgerBound(env) || !uid || !order) return false;
  try {
    const result = await env.LEDGER_DB.prepare(
      `INSERT INTO order_ledger (client_order_id, uid, exchange, symbol, side, capital_usd, leverage, tp_percent, sl_percent, requested_mode, status, created_at, updated_at, details_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', ?11, ?11, ?12)
       ON CONFLICT(client_order_id) DO UPDATE SET attempts = attempts + 1, updated_at = excluded.updated_at
       WHERE order_ledger.uid = excluded.uid`,
    ).bind(order.clientOrderId, uid, order.exchange, order.symbol, order.side, order.capitalUsd, order.leverage,
      order.tpPercent, order.slPercent, requestedMode || null, now, JSON.stringify(order)).run();
    // D1 reports zero changed rows when a clientOrderId is already owned by another UID.
    // Do not claim that cross-account intent was recorded successfully.
    return result?.meta?.changes === undefined ? true : result.meta.changes > 0;
  } catch {
    return false;
  }
}

/** Atomically records a one-shot order intent. Unlike recordIntent, duplicates are never treated as permission to submit again. */
export async function recordIntentOnce(env, uid, order, requestedMode, now = Date.now()) {
  if (!ledgerBound(env) || !uid || !order) return false;
  try {
    const result = await env.LEDGER_DB.prepare(
      `INSERT OR IGNORE INTO order_ledger
       (client_order_id, uid, exchange, symbol, side, capital_usd, leverage, tp_percent, sl_percent, requested_mode, status, created_at, updated_at, details_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', ?11, ?11, ?12)`,
    ).bind(order.clientOrderId, uid, order.exchange, order.symbol, order.side, order.capitalUsd, order.leverage,
      order.tpPercent, order.slPercent, requestedMode || null, now, JSON.stringify(order)).run();
    return result?.meta?.changes === 1;
  } catch {
    return false;
  }
}

/** Stores the server's answer. Only the owner's row is touched. */
export async function recordOutcome(env, uid, clientOrderId, outcome, now = Date.now()) {
  if (!ledgerBound(env) || !uid || !clientOrderId) return false;
  const status = STATUSES.has(outcome?.status) ? outcome.status : 'failed';
  try {
    await env.LEDGER_DB.prepare(
      `UPDATE order_ledger SET status = ?1, mode = ?2, http_status = ?3, exchange_order_id = ?4, error = ?5, updated_at = ?6, result_json = ?7
       WHERE client_order_id = ?8 AND uid = ?9`,
    ).bind(status, outcome.mode || null, Number.isInteger(outcome.httpStatus) ? outcome.httpStatus : null,
      outcome.exchangeOrderId ? String(outcome.exchangeOrderId).slice(0, 80) : null,
      outcome.error ? String(outcome.error).slice(0, 200) : null, now, JSON.stringify(outcome), clientOrderId, uid).run();
    return true;
  } catch {
    return false;
  }
}

/** Maps an /api/orders response onto a ledger status. */
export function outcomeFromResponse(httpStatus, payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const definitelyNotSent = new Set([
    'live_execution_not_enabled', 'live_not_authorized_for_user',
    'bitget_credentials_not_configured',
    'invalid_bitget_base_url', 'untrusted_bitget_base_url', 'symbol_not_in_trading_universe', 'unsupported_exchange',
    'bitget_positions_unavailable', 'bitget_egress_blocked', 'portfolio_positions_unavailable',
    'bitget_ticker_unavailable', 'rate_limited'
  ]);
  if (definitelyNotSent.has(p.error) || String(p.error || '').startsWith('bitget_leverage_rejected:') || httpStatus === 429) {
    return { status: 'rejected', mode: p.mode, httpStatus, error: p.error || 'rate_limited' };
  }
  if (p.error === 'exchange_unreachable' || httpStatus >= 500) {
    // A generic server/gateway failure does not prove that the exchange did not accept the order.
    return { status: 'ambiguous', mode: p.mode, httpStatus, error: p.error || `http_${httpStatus}` };
  }
  if (httpStatus >= 200 && httpStatus < 300 && p.ok === true) {
    return { status: p.mode === 'live' ? 'accepted' : 'simulated', mode: p.mode, httpStatus, exchangeOrderId: p.exchangeOrderId };
  }
  return { status: 'rejected', mode: p.mode, httpStatus, error: p.error || `http_${httpStatus}` };
}

/** Newest-first page of one user's orders. `before` is the id of the last row of the previous page. */
export async function listOrders(env, uid, { limit = 50, before } = {}) {
  if (!ledgerBound(env)) return { ok: false, error: 'ledger_not_configured' };
  const n = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 100);
  const cursor = Number.parseInt(before, 10);
  try {
    const stmt = Number.isFinite(cursor) && cursor > 0
      ? env.LEDGER_DB.prepare('SELECT * FROM order_ledger WHERE uid = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3').bind(uid, cursor, n + 1)
      : env.LEDGER_DB.prepare('SELECT * FROM order_ledger WHERE uid = ?1 ORDER BY id DESC LIMIT ?2').bind(uid, n + 1);
    const { results } = await stmt.all();
    const rows = results || [];
    const page = rows.slice(0, n);
    return { ok: true, orders: page, nextCursor: rows.length > n ? page[page.length - 1].id : null };
  } catch {
    return { ok: false, error: 'ledger_unavailable' };
  }
}

/** Read-only ledger health with safe, low-cardinality diagnostics. Never returns SQL or credentials. */
export async function ledgerHealthStatus(env) {
  if (!ledgerBound(env)) return { status: 'not_bound', reason: 'd1_binding_missing', errorCode: null };
  try {
    await env.LEDGER_DB.prepare('SELECT id, client_order_id, uid, status FROM order_ledger LIMIT 1').first();
    return { status: 'ready', reason: null, errorCode: null };
  } catch (error) {
    const message = String(error?.message || error || '').toLowerCase();
    const rawCode = String(error?.code || '').trim();
    if (error?.code === 'd1_read_budget' && error?.reason === 'exhausted') {
      return { status: 'quota_exhausted', reason: 'd1_daily_quota_exhausted', errorCode: 'd1_read_budget' };
    }
    const errorCode = /^[a-z0-9_-]{1,32}$/i.test(rawCode) ? rawCode : null;
    if (/no such table|no such column|has no column/.test(message)) {
      return { status: 'migration_missing', reason: /column/.test(message) ? 'schema_column_missing' : 'schema_table_missing', errorCode };
    }
    if (/exceeded d1|daily row.*limit|7500/.test(message)) return { status: 'quota_exhausted', reason: 'd1_daily_quota_exhausted', errorCode };
    return { status: 'unreachable', reason: 'd1_query_failed', errorCode };
  }
}

/** Backwards-compatible status-only helper. */
export async function ledgerStatus(env) {
  return (await ledgerHealthStatus(env)).status;
}
