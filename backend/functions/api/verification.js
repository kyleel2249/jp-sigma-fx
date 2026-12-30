import { clientKey, corsHeaders, error, json, rateLimit } from '../_lib/http.js';
import { requireUser } from '../_lib/auth.js';
import { resolveBitgetBaseUrl } from './orders.js';
import { bitgetFetch } from '../_lib/bitget.js';
import { bitgetFetch as boundedFetch } from '../_lib/bitget-net.js';
import { STAGES, STATUS, advanceRun, bound, listRuns, loadRun, newRun, recordable, saveRun, setStage, signalStage, signedGet, stopAfter, summarize } from '../_lib/execution-verification.js';

/** Each run costs several Bitget calls; Workers Free allows 50 subrequests per request. */
const ADVANCE_BATCH = 4;
const hasKeys = (env) => Boolean(env.BITGET_API_KEY && (env.BITGET_SECRET_KEY || env.BITGET_API_SECRET) && env.BITGET_API_PASSPHRASE);

const view = (r) => ({
  clientOrderId: r.client_order_id, symbol: r.symbol, side: r.side, origin: r.origin, outcome: r.outcome, open: r.open,
  exchangeOrderId: r.exchange_order_id, filledSize: r.filled_size, avgPrice: r.avg_price, createdAt: r.created_at, updatedAt: r.updated_at,
  stages: STAGES.map((stage) => ({ stage, ...r.stages[stage] })),
});

/** GET /api/verification?limit=30 : recent runs, each stage with its status, timestamp and failure reason. */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`vg:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  const limit = Math.min(Math.max(Number.parseInt(new URL(request.url).searchParams.get('limit'), 10) || 30, 1), 100);
  const result = await listRuns(env, auth.uid, { limit });
  if (!result.ok) return json(result, 503, cors);
  return json({ ok: true, summary: summarize(result.runs), runs: result.runs.map(view) }, 200, cors);
}

/** Read-only checks against the real exchange. No order is sent, so no order stage can pass here. */
async function probe(env, base) {
  const checks = [];
  const add = (check, ok, detail) => checks.push({ check, status: ok ? STATUS.PASSED : STATUS.FAILED, at: Date.now(), reason: ok ? null : detail });
  const get = async (path) => {
    const response = await bitgetFetch(env, (u, i) => boundedFetch(u, i))(`${base}${path}`);
    const body = await response.json().catch(() => null);
    return { ok: response.ok && body?.code === '00000', body, detail: `Bitget HTTP ${response.status} code ${body?.code ?? 'none'}` };
  };
  const symbols = [
    { symbol: 'GBPUSDUSDT', key: 'gbpusd' },
    { symbol: 'XAUUSDT', key: 'gold' },
  ];
  for (const { symbol, key } of symbols) {
    for (const [suffix, path] of [
      ['market_ticker', `/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${symbol}`],
      ['market_candles_1h', `/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=1H&limit=5`],
      ['market_candles_5m', `/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=5m&limit=5`],
    ]) {
      try { const r = await get(path); add(`${key === 'gbpusd' ? '' : 'gold_'}${suffix}`, r.ok && Boolean(r.body.data?.length), r.detail); }
      catch (e) { add(`${key === 'gbpusd' ? '' : 'gold_'}${suffix}`, false, String(e.message || e).slice(0, 120)); }
    }
  }
  if (!hasKeys(env)) add('signed_positions', false, 'bitget_credentials_not_configured');
  else {
    try { const r = await signedGet(env, base, '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT'); add('signed_positions', r.ok, `Bitget HTTP ${r.http} code ${r.code ?? 'none'}${r.msg ? `: ${r.msg}` : ''}`); }
    catch (e) { add('signed_positions', false, String(e.message || e).slice(0, 120)); }
    for (const { symbol, key } of symbols) {
      for (const [suffix, path] of [
        ['signed_position_history', `/api/v2/mix/position/history-position?productType=USDT-FUTURES&symbol=${symbol}&limit=1`],
        ['signed_fills', `/api/v2/mix/order/fills?productType=USDT-FUTURES&symbol=${symbol}&startTime=${Date.now() - 86_400_000}&endTime=${Date.now()}&limit=1`],
      ]) {
        try { const r = await signedGet(env, base, path); add(`${key === 'gbpusd' ? '' : 'gold_'}${suffix}`, r.ok, `Bitget HTTP ${r.http} code ${r.code ?? 'none'}${r.msg ? `: ${r.msg}` : ''}`); }
        catch (e) { add(`${key === 'gbpusd' ? '' : 'gold_'}${suffix}`, false, String(e.message || e).slice(0, 120)); }
      }
    }
  }
  return { ok: true, orderSent: false, readsPassed: checks.every((c) => c.status === STATUS.PASSED), checks };
}

/**
 * POST /api/verification
 *   { action: 'advance' }  asks Bitget about every open run (oldest check first)
 *   { action: 'probe' }    read-only market-data and signed-read checks; places nothing
 *   { action: 'blocked', clientOrderId, symbol, side, reason, strategyId, sessionEvidence }  the phone stopped an order
 */
export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`vp:${clientKey(request)}`, 30, 60_000)) return error(429, 'rate_limited');
  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const internalProbe = body?.action === 'probe' &&
    typeof env.DEPT_RUNNER_TOKEN === 'string' && env.DEPT_RUNNER_TOKEN.length >= 32 &&
    request.headers.get('x-dept-runner-token') === env.DEPT_RUNNER_TOKEN;
  let auth = null;
  if (!internalProbe) {
    auth = await requireUser(request, env);
    if (auth.error) return error(401, auth.error);
  }

  if (body?.action === 'blocked') {
    if (!recordable(body)) return error(400, 'invalid_blocked_report');
    if (!bound(env)) return json({ ok: true, recorded: false }, 200, cors);
    // The server's own record always wins over a phone report.
    if (await loadRun(env, auth.uid, body.clientOrderId)) return json({ ok: true, recorded: false }, 200, cors);
    const now = Date.now();
    const run = newRun({ uid: auth.uid, clientOrderId: body.clientOrderId, symbol: body.symbol, side: body.side, origin: 'phone_blocked' }, now);
    setStage(run.stages, 'MARKET_DATA', STATUS.NOT_OBSERVED, 'stopped on the phone before reaching the server', null, now);
    signalStage(run.stages, body, now);
    setStage(run.stages, 'STRATEGY_VALIDATION', STATUS.NOT_OBSERVED, 'stopped on the phone before reaching the server', null, now);
    setStage(run.stages, 'ORDER_SUBMISSION', STATUS.FAILED, `not submitted: ${String(body.reason || 'no reason given')}`, { source: 'reported_by_app' }, now);
    stopAfter(run.stages, 'ORDER_SUBMISSION', now);
    run.open = false;
    return json({ ok: true, recorded: await saveRun(env, run, now) }, 200, cors);
  }

  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return error(503, endpoint.error);
  if (body?.action === 'probe') {
    if (!rateLimit(`vpr:${clientKey(request)}`, 6, 60_000)) return error(429, 'rate_limited');
    return json(await probe(env, endpoint.base), 200, cors);
  }
  if (body?.action !== 'advance') return error(400, 'unknown_action');
  if (!hasKeys(env)) return error(503, 'bitget_credentials_not_configured');
  const open = await listRuns(env, auth.uid, { limit: ADVANCE_BATCH, openOnly: true });
  if (!open.ok) return json(open, 503, cors);
  for (const run of open.runs) await saveRun(env, await advanceRun(run, env, endpoint.base));
  return json({ ok: true, checked: open.runs.length }, 200, cors);
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
