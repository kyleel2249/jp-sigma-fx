import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import { FX_HISTORY_SERIES, historyDbReady, loadDaily, schedulerAuthorised } from '../../_lib/fx-history.js';
import { logReturns, volatilityRegimes } from '../../_lib/fx-analytics.js';
import { bandForecast } from '../../_lib/fx-forecast.js';

const SNAPSHOT_KIND = 'research';
const MAX_SNAPSHOT_BYTES = 250_000;
const STALE_MS = 21 * 86_400_000;
const json = (body, status, cors, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...extra, ...cors } });

/**
 * GET /api/market/fx-analysis?pair=GBPUSD
 * The stored pattern + walk-forward report (computed offline by backend/scripts/fx-history-research.mjs) plus a light live
 * block (current volatility regime and EWMA price bands) computed here from the latest 600 stored closes. Research only:
 * `tradable` is always false and no order route consults this data.
 */
export async function onRequestGet({ request, env, nowMs }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`fxa:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const pair = String(new URL(request.url).searchParams.get('pair') || 'GBPUSD').toUpperCase();
  if (!FX_HISTORY_SERIES[pair]) return error(400, `pair must be one of ${Object.keys(FX_HISTORY_SERIES).join(',')}`);
  if (!historyDbReady(env)) return error(503, 'history_database_unavailable');
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  try {
    const snap = await env.LEDGER_DB.prepare('SELECT generated_at, rows, first_date, last_date, report_json FROM fx_analysis_snapshot WHERE pair = ?1 AND kind = ?2').bind(pair, SNAPSHOT_KIND).first();
    const recent = await loadDaily(env.LEDGER_DB, pair, { limit: 600, newestFirst: true });
    if (recent.length < 300 && !snap) return json({ ok: false, status: 'no_history_loaded', pair, hint: 'Run the FX history research job (docs/FX_HISTORY_ANALYSIS.md).' }, 404, cors, { 'cache-control': 'no-store' });
    let report = null; try { report = snap?.report_json ? JSON.parse(snap.report_json) : null; } catch { report = null; }
    let live = null;
    if (recent.length >= 300) {
      const closes = recent.map((r) => r.close);
      live = { asOfDate: recent[recent.length - 1].date, lastClose: closes[closes.length - 1], volatility: volatilityRegimes(logReturns(closes)), ...bandForecast(closes) };
    }
    const generatedAt = Number(snap?.generated_at) || null;
    return json({
      ok: true, pair, tradable: false, purpose: 'research',
      snapshot: snap ? { generatedAt, rows: Number(snap.rows), first: snap.first_date, last: snap.last_date, stale: generatedAt ? now - generatedAt > STALE_MS : true, report } : null,
      live,
      limits: ['Daily noon rates, not OHLC bars; no volume.', 'Walk-forward results describe the past and are not a profit guarantee.', 'GBPUSD is not in the tradable symbol list (XAUT, SOL, SOPH).'],
    }, 200, cors, { 'cache-control': 'public, max-age=300' });
  } catch (e) {
    log('fx_analysis_read_failed', { reason: String(e?.message || e).slice(0, 100) });
    return error(502, 'analysis_unavailable');
  }
}

/** POST /api/market/fx-analysis: stores the report produced by the research job (scheduler token). */
export async function onRequestPost({ request, env, nowMs }) {
  if (!schedulerAuthorised(request, env)) return error(401, 'unauthorized_scheduler');
  if (!historyDbReady(env)) return error(503, 'history_database_unavailable');
  let body; try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const pair = String(body?.pair || '').toUpperCase();
  if (!FX_HISTORY_SERIES[pair]) return error(400, 'unsupported_pair');
  if (!body?.report || typeof body.report !== 'object' || !body.report.sample || !body.report.forecast) return error(400, 'invalid_report');
  const text = JSON.stringify(body.report);
  if (text.length > MAX_SNAPSHOT_BYTES) return error(400, 'report_too_large');
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  try {
    await env.LEDGER_DB.prepare(`INSERT INTO fx_analysis_snapshot (pair, kind, generated_at, rows, first_date, last_date, report_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
      ON CONFLICT(pair, kind) DO UPDATE SET generated_at = excluded.generated_at, rows = excluded.rows, first_date = excluded.first_date, last_date = excluded.last_date, report_json = excluded.report_json`)
      .bind(pair, SNAPSHOT_KIND, now, Number(body.report.sample.rows) || 0, body.report.sample.first || null, body.report.sample.last || null, text).run();
    return json({ ok: true, pair, generatedAt: now, bytes: text.length }, 200, {}, { 'cache-control': 'no-store' });
  } catch (e) {
    log('fx_analysis_write_failed', { reason: String(e?.message || e).slice(0, 100) });
    return error(502, 'analysis_not_saved');
  }
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
