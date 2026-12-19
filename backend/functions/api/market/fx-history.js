import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import { canonicalDailyPair, loadBitgetDaily, DAILY_PAIR, DAILY_PROVIDER, DAILY_SYMBOL } from '../../_lib/bitget-daily.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const json = (body, status, cors, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...extra, ...cors } });

/**
 * GET /api/market/fx-history?pair=GBPUSD&from=2026-01-01&to=2026-12-31&limit=1000[&format=csv][&meta=1][&newest=1]
 * Daily OHLCV of the Bitget GBPUSDUSDT USDT-FUTURES contract (research data, not a trading feed), read live from Bitget.
 * `meta=1` returns only the row count and date range. There is no stored or third-party reference-rate history.
 */
export async function onRequestGet({ request, env, nowMs, fetchImpl }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`fxh:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  const p = new URL(request.url).searchParams;
  if (!canonicalDailyPair(p.get('pair'))) return error(400, `pair must be ${DAILY_PAIR}`);
  const from = p.get('from') || undefined; const to = p.get('to') || undefined;
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) return error(400, 'from and to must be YYYY-MM-DD');
  const limit = Math.min(Math.max(parseInt(p.get('limit') || '1000', 10) || 1000, 1), 1000);
  const loaded = await loadBitgetDaily(env, { limit: 1000, now: typeof nowMs === 'number' ? nowMs : Date.now(), ...(fetchImpl ? { fetchImpl } : {}) });
  if (!loaded.ok) {
    log('fx_history_read_failed', { reason: loaded.reason });
    return json({ ok: false, status: loaded.status, error: 'history_unavailable', reason: loaded.reason }, 502, cors, { 'cache-control': 'no-store' });
  }
  let rows = loaded.rows.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
  const source = `${DAILY_SYMBOL} ${DAILY_PROVIDER} 1d`;
  if (p.get('meta') === '1') {
    return json({ ok: true, pair: DAILY_PAIR, source, rows: rows.length, first: rows[0]?.date || null, last: rows.at(-1)?.date || null }, 200, cors, { 'cache-control': 'public, max-age=300' });
  }
  rows = rows.slice(-limit);
  if (p.get('newest') === '1') rows = [...rows].reverse();
  if (p.get('format') === 'csv') {
    const csv = `date,open,high,low,close,volume\n${rows.map((r) => `${r.date},${r.open},${r.high},${r.low},${r.close},${r.volume}`).join('\n')}\n`;
    return new Response(csv, { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${DAILY_PAIR.toLowerCase()}_daily.csv"`, 'cache-control': 'public, max-age=300', ...cors } });
  }
  return json({ ok: true, pair: DAILY_PAIR, kind: 'daily_ohlcv', source, count: rows.length, rows }, 200, cors, { 'cache-control': 'public, max-age=300' });
}

/** Third-party daily-close uploads are retired: history comes from Bitget only. */
export async function onRequestPost({ request, env }) {
  return json({ ok: false, error: 'fx_history_upload_retired', message: 'Daily history is read from Bitget GBPUSDUSDT USDT-FUTURES. External uploads are disabled.' }, 410, corsHeaders(request, env), { 'cache-control': 'no-store' });
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
