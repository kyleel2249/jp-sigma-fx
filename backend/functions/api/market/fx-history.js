import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import { FX_HISTORY_SERIES, historyDbReady, historyMeta, loadDaily, sanitizeHistoryUpload, schedulerAuthorised, upsertDaily } from '../../_lib/fx-history.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const json = (body, status, cors, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...extra, ...cors } });

/**
 * GET /api/market/fx-history?pair=GBPUSD&from=1971-01-01&to=2026-12-31&limit=20000[&format=csv][&meta=1]
 * Long-run daily closes (research data, not a trading feed). `meta=1` returns only the row count and date range.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`fxh:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const p = new URL(request.url).searchParams;
  const pair = String(p.get('pair') || 'GBPUSD').toUpperCase();
  if (!FX_HISTORY_SERIES[pair]) return error(400, `pair must be one of ${Object.keys(FX_HISTORY_SERIES).join(',')}`);
  const from = p.get('from') || undefined; const to = p.get('to') || undefined;
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) return error(400, 'from and to must be YYYY-MM-DD');
  const limit = Math.min(Math.max(parseInt(p.get('limit') || '20000', 10) || 20000, 1), 20000);
  if (!historyDbReady(env)) return error(503, 'history_database_unavailable');
  try {
    if (p.get('meta') === '1') return json({ ok: true, pair, source: FX_HISTORY_SERIES[pair].label, ...(await historyMeta(env.LEDGER_DB, pair)) }, 200, cors, { 'cache-control': 'public, max-age=300' });
    const rows = await loadDaily(env.LEDGER_DB, pair, { from, to, limit, newestFirst: p.get('newest') === '1' });
    if (p.get('format') === 'csv') {
      const csv = `date,close\n${rows.map((r) => `${r.date},${r.close}`).join('\n')}\n`;
      return new Response(csv, { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${pair.toLowerCase()}_daily.csv"`, 'cache-control': 'public, max-age=300', ...cors } });
    }
    return json({ ok: true, pair, kind: 'daily_close', source: FX_HISTORY_SERIES[pair].label, count: rows.length, rows }, 200, cors, { 'cache-control': 'public, max-age=300' });
  } catch (e) {
    log('fx_history_read_failed', { reason: String(e?.message || e).slice(0, 100) });
    return error(502, 'history_unavailable');
  }
}

/** POST /api/market/fx-history: the research job uploads validated closes in chunks of up to 1000 rows (scheduler token). */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!schedulerAuthorised(request, env)) return error(401, 'unauthorized_scheduler');
  if (!historyDbReady(env)) return error(503, 'history_database_unavailable');
  let body; try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const clean = sanitizeHistoryUpload(body);
  if (!clean.ok) return error(400, clean.error);
  try {
    const stored = await upsertDaily(env.LEDGER_DB, clean.pair, clean.rows, clean.source);
    return json({ ok: true, pair: clean.pair, stored, issues: clean.issues.slice(0, 20) }, 200, cors, { 'cache-control': 'no-store' });
  } catch (e) {
    log('fx_history_write_failed', { reason: String(e?.message || e).slice(0, 100) });
    return error(502, 'history_not_saved');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
