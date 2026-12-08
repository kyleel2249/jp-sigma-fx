// Long-run daily FX history for research (pattern and predictive analysis). It is NOT a trading feed: nothing here can
// open, size or approve an order, and the tradable symbols stay XAUT, SOL and SOPH (see trading-universe.js).
//
// Source: FRED (Federal Reserve Board H.10 noon buying rates in New York), series DEXUSUK = US dollars per British pound,
// i.e. GBPUSD quoted directly, daily from 1971. Values are one noon rate per business day, not OHLC bars, and carry no volume.
// Real GBPUSDT (the crypto contract) has only a few years of history and is a different instrument.
import { log } from './http.js';

export const FX_HISTORY_SERIES = Object.freeze({
  GBPUSD: Object.freeze({ fred: 'DEXUSUK', label: 'GBP/USD (USD per GBP), H.10 noon rate', startsApprox: '1971-01-04' }),
});
export const HISTORY_SOURCE = 'fred:DEXUSUK';
export const FRED_CSV_URL = (id) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(id)}`;
export const MAX_UPSERT_ROWS = 1000;      // 1000 rows / 33 rows per statement = 31 statements, under the Workers Free limit of 50 D1 queries
const ROWS_PER_STATEMENT = 33;            // 3 bound parameters per row, D1 allows 100 per statement
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const isRealDate = (s) => DATE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Parses a FRED graph CSV ("observation_date,DEXUSUK" or the older "DATE,DEXUSUK"). "." marks a missing day and is skipped. */
export function parseFredCsv(text, seriesId = 'DEXUSUK') {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) throw new Error('fred_csv_empty');
  const header = lines[0].split(',').map((h) => h.trim());
  if (!/^(observation_date|date)$/i.test(header[0]) || header[1] !== seriesId) throw new Error(`fred_csv_unexpected_header:${lines[0].slice(0, 60)}`);
  const byDate = new Map();
  let malformed = 0;
  for (const line of lines.slice(1)) {
    const [date, value] = line.split(',');
    if (value === undefined || value.trim() === '.' || value.trim() === '') continue;
    const close = Number(value);
    if (!isRealDate(date) || !Number.isFinite(close)) { malformed++; continue; }
    byDate.set(date, close);   // a repeated date keeps the later line
  }
  if (malformed > 0) log('fx_history_malformed_rows', { malformed });
  return [...byDate].map(([date, close]) => ({ date, close })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * Checks a daily series. Hard failures (bad date, non-positive close, unsorted/duplicate dates) reject it; large moves and long
 * gaps are reported as issues for a human to look at, never silently "fixed" by deleting or interpolating data.
 */
export function validateDailySeries(rows, { maxMove = 0.12, maxGapDays = 7 } = {}) {
  const issues = [];
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, fatal: ['empty_series'], issues, rows: [] };
  const fatal = [];
  let prev = null;
  for (const r of rows) {
    if (!r || !isRealDate(String(r.date))) { fatal.push(`bad_date:${r?.date}`); break; }
    if (!(Number(r.close) > 0) || !Number.isFinite(Number(r.close))) { fatal.push(`non_positive_close:${r.date}`); break; }
    if (prev) {
      if (r.date <= prev.date) { fatal.push(`not_strictly_increasing:${r.date}`); break; }
      const move = Math.abs(Math.log(r.close / prev.close));
      if (move > maxMove) issues.push({ type: 'large_move', date: r.date, logMove: Number(move.toFixed(4)) });
      const gap = (Date.parse(`${r.date}T00:00:00Z`) - Date.parse(`${prev.date}T00:00:00Z`)) / 86_400_000;
      if (gap > maxGapDays) issues.push({ type: 'gap', from: prev.date, to: r.date, days: gap });
    }
    prev = r;
  }
  return { ok: fatal.length === 0, fatal, issues, rows: fatal.length ? [] : rows, count: rows.length, first: rows[0]?.date, last: rows[rows.length - 1]?.date };
}

/** Request-body check for the ingest endpoint. Returns { ok, rows } or { ok:false, error }. */
export function sanitizeHistoryUpload(body) {
  const pair = String(body?.pair || '').toUpperCase();
  if (!FX_HISTORY_SERIES[pair]) return { ok: false, error: 'unsupported_pair' };
  if (!Array.isArray(body?.rows) || body.rows.length === 0) return { ok: false, error: 'rows_required' };
  if (body.rows.length > MAX_UPSERT_ROWS) return { ok: false, error: `too_many_rows_max_${MAX_UPSERT_ROWS}` };
  const rows = body.rows.map((r) => ({ date: String(r?.date), close: Number(r?.close) }));
  const verdict = validateDailySeries(rows);
  if (!verdict.ok) return { ok: false, error: verdict.fatal[0] };
  return { ok: true, pair, rows, source: HISTORY_SOURCE, issues: verdict.issues };
}

export const historyDbReady = (env) => Boolean(env?.LEDGER_DB && typeof env.LEDGER_DB.prepare === 'function');

/** Idempotent upsert; re-sending a date replaces its close (FRED occasionally revises). */
export async function upsertDaily(db, pair, rows, source = HISTORY_SOURCE, now = Date.now()) {
  const statements = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
    const chunk = rows.slice(i, i + ROWS_PER_STATEMENT);
    const values = chunk.map((_, k) => `(?${k * 3 + 1}, ?${k * 3 + 2}, ?${k * 3 + 3}, '${source.replace(/[^a-z0-9:_-]/gi, '')}', ${Number(now)})`).join(', ');
    statements.push(db.prepare(`INSERT INTO fx_daily (pair, date, close, source, updated_at) VALUES ${values}
      ON CONFLICT(pair, date) DO UPDATE SET close = excluded.close, source = excluded.source, updated_at = excluded.updated_at`)
      .bind(...chunk.flatMap((r) => [pair, r.date, r.close])));
  }
  await db.batch(statements);
  return rows.length;
}

export async function historyMeta(db, pair) {
  const row = await db.prepare('SELECT COUNT(*) AS rows, MIN(date) AS first, MAX(date) AS last, MAX(updated_at) AS updatedAt FROM fx_daily WHERE pair = ?1').bind(pair).first();
  return { rows: Number(row?.rows) || 0, first: row?.first || null, last: row?.last || null, updatedAt: row?.updatedAt || null };
}

export async function loadDaily(db, pair, { from = '0000-00-00', to = '9999-12-31', limit = 20_000, newestFirst = false } = {}) {
  const sql = `SELECT date, close FROM fx_daily WHERE pair = ?1 AND date >= ?2 AND date <= ?3 ORDER BY date ${newestFirst ? 'DESC' : 'ASC'} LIMIT ?4`;
  const { results } = await db.prepare(sql).bind(pair, from, to, limit).all();
  const rows = (results || []).map((r) => ({ date: r.date, close: Number(r.close) }));
  return newestFirst ? rows.reverse() : rows;
}

export function schedulerAuthorised(request, env) {
  const expected = env?.GOLD_SCHEDULER_TOKEN;
  const supplied = request.headers.get('x-gold-scheduler-token') || '';
  if (typeof expected !== 'string' || expected.length < 32 || supplied.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < supplied.length; i++) diff |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
