import { corsHeaders, error, rateLimit, clientKey, log } from '../../_lib/http.js';
import { canonicalDailyPair, loadBitgetDaily, DAILY_PAIR, DAILY_PROVIDER, DAILY_SYMBOL } from '../../_lib/bitget-daily.js';
import { logReturns, volatilityRegimes } from '../../_lib/fx-analytics.js';
import { bandForecast } from '../../_lib/fx-forecast.js';

const MIN_CLOSES = 30;   // enough for the EWMA seed and a first volatility reading; regimes need 200+ and say so when short
const json = (body, status, cors, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...extra, ...cors } });

/**
 * GET /api/market/fx-analysis?pair=GBPUSD
 * Research-only volatility regime and EWMA price bands computed live from Bitget GBPUSDUSDT daily closes. `tradable` is
 * always false and no order route consults this data. Short Bitget history is reported as such, never padded from another
 * source.
 */
export async function onRequestGet({ request, env, nowMs, fetchImpl }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`fxa:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  if (!canonicalDailyPair(new URL(request.url).searchParams.get('pair'))) return error(400, `pair must be ${DAILY_PAIR}`);
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const loaded = await loadBitgetDaily(env, { limit: 1000, now, ...(fetchImpl ? { fetchImpl } : {}) });
  if (!loaded.ok) {
    log('fx_analysis_read_failed', { reason: loaded.reason });
    return json({ ok: false, status: loaded.status, error: 'analysis_unavailable', reason: loaded.reason }, 502, cors, { 'cache-control': 'no-store' });
  }
  const closes = loaded.rows.map((r) => r.close);
  const limits = [
    'Daily closes of the Bitget GBPUSDUSDT perpetual only; no spot-FX reference rates.',
    'Bands describe past volatility and are not a profit guarantee.',
    'Research only: no order route consults this data.',
  ];
  if (closes.length < MIN_CLOSES) {
    return json({ ok: true, pair: DAILY_PAIR, tradable: false, purpose: 'research', source: `${DAILY_SYMBOL} ${DAILY_PROVIDER} 1d`, status: 'insufficient_history', have: closes.length, need: MIN_CLOSES, live: null, limits }, 200, cors, { 'cache-control': 'no-store' });
  }
  const live = { asOfDate: loaded.rows.at(-1).date, lastClose: closes.at(-1), bars: closes.length, volatility: volatilityRegimes(logReturns(closes)), ...bandForecast(closes) };
  return json({ ok: true, pair: DAILY_PAIR, tradable: false, purpose: 'research', source: `${DAILY_SYMBOL} ${DAILY_PROVIDER} 1d`, status: 'ok', live, limits }, 200, cors, { 'cache-control': 'public, max-age=300' });
}

/** Stored third-party research snapshots are retired: the analysis is computed live from Bitget. */
export async function onRequestPost({ request, env }) {
  return json({ ok: false, error: 'fx_analysis_upload_retired', message: 'Analysis is computed live from Bitget GBPUSDUSDT daily candles. Report uploads are disabled.' }, 410, corsHeaders(request, env), { 'cache-control': 'no-store' });
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
