// Runs in front of every /api route. It adds what the individual handlers lack and records the order ledger.
//  1. CORS + security headers on EVERY response (error() responses such as 401/429 previously had no CORS headers,
//     so browser callers could not read them).
//  2. For POST /api/orders only: refuse any symbol the user has not selected (default GBP/USD) before anything else runs.
//  3. For POST /api/orders only: refuse live entries at weekends (Saturday/Sunday UTC are for review, backtesting and
//     forward testing). Paper orders are unaffected.
//  4. For POST /api/orders only: refuse live retest-agent orders unless the strategy is in the latest weekend ranking
//     (best strategies only). No ranking yet = not blocked; a ranking older than 14 days blocks.
//  5. For POST /api/orders only: write the intent to the D1 ledger before the order is processed and the outcome
//     afterwards. Ledger problems are swallowed; order handling itself is never changed by this file.
import { corsHeaders } from '../_lib/http.js';
import { normalizeEnv } from '../_lib/provider-config.js';
import { requireUser } from '../_lib/auth.js';
import { limitsFromEnv, riskPolicyFromEnv, validateOrder } from '../_lib/risk.js';
import { ledgerBound, outcomeFromResponse, recordIntent, recordOutcome } from '../_lib/ledger.js';
import { allowedSymbolsFor, isTradableSymbol, symbolRejection } from '../_lib/trading-universe.js';
import { weekendResearchWindow, weekendRejection } from '../_lib/trading-calendar.js';
import { loadRankings, strategyEligibility } from '../_lib/strategy-rankings.js';
import { isRetestAgentOrder } from './orders.js';
import { D1BudgetError, guardDatabase, isD1LimitError, nextResetMs, syncD1Usage } from '../_lib/d1-guard.js';

const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

function withHeaders(response, extra) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extra)) if (!headers.has(k) || k.startsWith('access-control')) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const refusal = (payload, status) => new Response(JSON.stringify(payload), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

/** An unexpected handler exception becomes a JSON 500 that still carries CORS/security headers (and no stack trace). */
async function safeNext(next) {
  try {
    return await next();
  } catch (e) {
    if (e?.code === 'd1_read_budget') return budgetRefusal(e);
    if (isD1LimitError(e)) return budgetRefusal(new D1BudgetError('unknown', nextResetMs(Date.now()), 'exhausted'));
    console.log(JSON.stringify({ event: 'api_unhandled_error', message: String(e?.message || e).slice(0, 200) }));
    return refusal({ ok: false, error: 'internal_error' }, 500);
  }
}

/** The D1 guard refused a research read to protect the day's row-read allowance: a clear 503 with the retry time. */
function budgetRefusal(e) {
  const retryAt = Number(e.retryAt) || 0;
  const res = refusal({
    ok: false, error: 'd1_read_budget', table: e.table, reason: e.reason,
    retryAt: retryAt ? new Date(retryAt).toISOString() : null,
    message: e.reason === 'exhausted'
      ? 'Cloudflare D1 has exhausted the account-wide daily row allowance. D1-backed reads, including risk and position checks, are paused until 00:00 UTC; live orders fail closed when required data cannot be verified.'
      : e.reason === 'write_shedding'
        ? 'Research data writes are paused to protect the daily D1 write allowance. Essential order, position, risk and ledger writes remain available.'
        : 'Research data reads are paused until the daily allowance resets at 00:00 UTC. Essential ledger, risk and position reads remain available.',
  }, 503);
  if (retryAt) res.headers.set('retry-after', String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000))));
  return res;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  normalizeEnv(env); // a key saved under an alias name is read under its canonical name
  const clockNow = () => (typeof context.nowMs === 'number' ? context.nowMs : Date.now());
  try { guardDatabase(env, { now: clockNow }); } catch { /* the guard is optional: handlers then use D1 directly */ }
  if (typeof context.waitUntil === 'function') context.waitUntil(syncD1Usage(env, clockNow()).catch(() => {}));
  const extra = { ...SECURITY_HEADERS, ...corsHeaders(request, env) };
  const path = new URL(request.url).pathname.replace(/\/+$/, '');

  if (request.method === 'POST' && path === '/api/orders') {
    try {
      let body = null;
      try { body = await request.clone().json(); } catch { /* malformed JSON is answered by the handler */ }
      if (body && typeof body === 'object') {
        const user = await requireUser(request, env);
        const allowed = await allowedSymbolsFor(env, user.uid);
        if (!isTradableSymbol(body.symbol, allowed)) {
          return withHeaders(refusal(symbolRejection(body.symbol, allowed), 422), extra);
        }
      }
      // nowMs is injected by tests only; Pages never sets it.
      const now = new Date(typeof context.nowMs === 'number' ? context.nowMs : Date.now());
      if (body && typeof body === 'object' && body.requestedMode === 'live' && weekendResearchWindow(now)) {
        return withHeaders(refusal(weekendRejection(now), 423), extra);
      }
      if (body && typeof body === 'object' && body.requestedMode === 'live' && isRetestAgentOrder(body) && ledgerBound(env) && riskPolicyFromEnv(env).governance !== 'self_approve') {
        let rankings = null;
        try { rankings = await loadRankings(env.LEDGER_DB); }
        catch (error) {
          if (error?.code === 'd1_read_budget' || isD1LimitError(error)) throw error;
          // Preserve the prior non-quota fallback; a hard D1 quota must never bypass strategy eligibility.
        }
        const eligibility = strategyEligibility(rankings, 'fx-break-retest', String(body.symbol || '').toUpperCase(), now.getTime());
        if (!eligibility.allowed) {
          return withHeaders(refusal({
            ok: false, error: 'strategy_not_among_best_ranked', reason: eligibility.reason,
            message: 'Only the strategies ranked best in the latest weekend research may trade live.',
          }, 403), extra);
        }
      }
    } catch (error) {
      if (error?.code === 'd1_read_budget') return withHeaders(budgetRefusal(error), extra);
      if (isD1LimitError(error)) return withHeaders(budgetRefusal(new D1BudgetError('unknown', nextResetMs(clockNow()), 'exhausted')), extra);
      throw error;
    }
  }

  if (request.method !== 'POST' || path !== '/api/orders' || !ledgerBound(env)) {
    return withHeaders(await safeNext(next), extra);
  }

  let uid = null;
  let order = null;
  let requestedMode;
  try {
    const auth = await requireUser(request, env);
    const body = await request.clone().json();
    const allowedSymbols = await allowedSymbolsFor(env, auth.uid);
    const v = validateOrder(body, { ...limitsFromEnv(env), allowedSymbols });
    if (!auth.error && v.ok) {
      uid = auth.uid;
      order = v.order;
      requestedMode = body.requestedMode === 'live' ? 'live' : 'paper';
      await recordIntent(env, uid, order, requestedMode);
    }
  } catch {
    // Unauthenticated or malformed requests are answered (and rejected) by the handler itself.
  }

  const response = await safeNext(next);
  if (uid && order) {
    const write = response.clone().json().catch(() => null)
      .then((payload) => recordOutcome(env, uid, order.clientOrderId, outcomeFromResponse(response.status, payload)));
    if (typeof context.waitUntil === 'function') context.waitUntil(write); else await write;
  }
  return withHeaders(response, extra);
}
