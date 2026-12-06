// Runs in front of every /api route. It adds what the individual handlers lack and records the order ledger.
//  1. CORS + security headers on EVERY response (error() responses such as 401/429 previously had no CORS headers,
//     so browser callers could not read them).
//  2. For POST /api/orders only: refuse any symbol the user has not selected (default XAUT, SOL, SOPH) before anything else runs.
//  3. For POST /api/orders only: refuse live entries at weekends (Saturday/Sunday UTC are for review, backtesting and
//     Demo forward testing). Demo and paper orders are unaffected.
//  4. For POST /api/orders only: refuse live Gold orders unless the Gold strategy is in the latest weekend ranking
//     (best strategies only). No ranking yet = not blocked; a ranking older than 14 days blocks.
//  5. For POST /api/orders only: write the intent to the D1 ledger before the order is processed and the outcome
//     afterwards. Ledger problems are swallowed; order handling itself is never changed by this file.
import { corsHeaders } from '../_lib/http.js';
import { normalizeEnv } from '../_lib/provider-config.js';
import { requireUser } from '../_lib/auth.js';
import { limitsFromEnv, validateOrder } from '../_lib/risk.js';
import { ledgerBound, outcomeFromResponse, recordIntent, recordOutcome } from '../_lib/ledger.js';
import { allowedSymbolsFor, isTradableSymbol, symbolRejection, withDemoGold } from '../_lib/trading-universe.js';
import { weekendResearchWindow, weekendRejection } from '../_lib/trading-calendar.js';
import { loadRankings, strategyEligibility } from '../_lib/strategy-rankings.js';
import { isGoldAgentOrder } from './orders.js';

const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

function withHeaders(response, extra) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extra)) if (!headers.has(k) || k.startsWith('access-control')) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const refusal = (payload, status) => new Response(JSON.stringify(payload), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export async function onRequest(context) {
  const { request, env, next } = context;
  normalizeEnv(env); // a key saved under an alias name is read under its canonical name
  const extra = { ...SECURITY_HEADERS, ...corsHeaders(request, env) };
  const path = new URL(request.url).pathname.replace(/\/+$/, '');

  if (request.method === 'POST' && path === '/api/orders') {
    let body = null;
    try { body = await request.clone().json(); } catch { /* malformed JSON is answered by the handler */ }
    if (body && typeof body === 'object') {
      const user = await requireUser(request, env);
      const allowed = withDemoGold(await allowedSymbolsFor(env, user.uid), body);
      if (!isTradableSymbol(body.symbol, allowed)) {
        return withHeaders(refusal(symbolRejection(body.symbol, allowed), 422), extra);
      }
    }
    // nowMs is injected by tests only; Pages never sets it.
    const now = new Date(typeof context.nowMs === 'number' ? context.nowMs : Date.now());
    if (body && typeof body === 'object' && body.requestedMode === 'live' && weekendResearchWindow(now)) {
      return withHeaders(refusal(weekendRejection(now), 423), extra);
    }
    if (body && typeof body === 'object' && body.requestedMode === 'live' && isGoldAgentOrder(body) && ledgerBound(env)) {
      const rankings = await loadRankings(env.LEDGER_DB).catch(() => null);
      const eligibility = strategyEligibility(rankings, 'gold-breakout-retest', String(body.symbol || '').toUpperCase(), now.getTime());
      if (!eligibility.allowed) {
        return withHeaders(refusal({
          ok: false, error: 'strategy_not_among_best_ranked', reason: eligibility.reason,
          message: 'Only the strategies ranked best in the latest weekend research may trade live.',
        }, 403), extra);
      }
    }
  }

  if (request.method !== 'POST' || path !== '/api/orders' || !ledgerBound(env)) {
    return withHeaders(await next(), extra);
  }

  let uid = null;
  let order = null;
  let requestedMode;
  try {
    const auth = await requireUser(request, env);
    const body = await request.clone().json();
    const allowedSymbols = withDemoGold(await allowedSymbolsFor(env, auth.uid), body);
    const v = validateOrder(body, { ...limitsFromEnv(env), allowedSymbols });
    if (!auth.error && v.ok) {
      uid = auth.uid;
      order = v.order;
      requestedMode = body.requestedMode === 'demo' || body.requestedMode === 'live' ? body.requestedMode : 'paper';
      await recordIntent(env, uid, order, requestedMode);
    }
  } catch {
    // Unauthenticated or malformed requests are answered (and rejected) by the handler itself.
  }

  const response = await next();
  if (uid && order) {
    const write = response.clone().json().catch(() => null)
      .then((payload) => recordOutcome(env, uid, order.clientOrderId, outcomeFromResponse(response.status, payload)));
    if (typeof context.waitUntil === 'function') context.waitUntil(write); else await write;
  }
  return withHeaders(response, extra);
}
