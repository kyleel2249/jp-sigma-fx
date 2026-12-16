// GET /api/d1-usage (signed-in users): today's estimated D1 row reads and writes against their budgets, which tables use them,
// the guard's level (ok / shedding / exhausted), the next 00:00 UTC reset and the last few days of recorded usage.
import { requireUser } from '../_lib/auth.js';
import { corsHeaders, json, rateLimit } from '../_lib/http.js';
import { d1UsageHistory, d1UsageSnapshot, syncD1Usage } from '../_lib/d1-guard.js';

export async function onRequestGet({ request, env, nowMs }) {
  const cors = corsHeaders(request, env);
  const auth = await requireUser(request, env);
  if (auth.error) return json({ ok: false, error: auth.error }, 401, cors);
  if (!rateLimit(`d1-usage:${auth.uid}`, 20, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429, cors);
  const now = Number(nowMs) || Date.now();
  await syncD1Usage(env, now).catch(() => {});
  const snapshot = d1UsageSnapshot(env, now);
  // History is read only while D1 is accepting queries, so asking for usage never adds to an exhausted day.
  const history = snapshot.level === 'exhausted' ? [] : await d1UsageHistory(env, 7, now);
  return json({ ok: true, ...snapshot, history }, 200, { 'cache-control': 'no-store', ...cors });
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
