import { loadRankings, saveRankings, sanitizeRankings } from '../../_lib/strategy-rankings.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function authorised(request, env) {
  const expected = env.GOLD_SCHEDULER_TOKEN;
  const supplied = request.headers.get('x-gold-scheduler-token') || '';
  return Boolean(expected) && expected.length >= 32 && safeEqual(supplied, expected);
}
const dbReady = (env) => env?.LEDGER_DB && typeof env.LEDGER_DB.prepare === 'function';

/** GET /api/strategy/rankings: the latest weekend ranking (scheduler token required). */
export async function onRequestGet({ request, env }) {
  if (!authorised(request, env)) return json({ ok: false, error: 'unauthorized_scheduler' }, 401);
  if (!dbReady(env)) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);
  try { return json({ ok: true, rankings: await loadRankings(env.LEDGER_DB) }); } catch { return json({ ok: false, error: 'rankings_unavailable' }, 502); }
}

/** POST /api/strategy/rankings: stores the ranking produced by the weekend research job. */
export async function onRequestPost({ request, env }) {
  if (!authorised(request, env)) return json({ ok: false, error: 'unauthorized_scheduler' }, 401);
  if (!dbReady(env)) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  const rankings = sanitizeRankings(body);
  if (!rankings) return json({ ok: false, error: 'invalid_rankings' }, 400);
  try {
    await saveRankings(env.LEDGER_DB, rankings);
    return json({ ok: true, eligible: rankings.eligible.length, benched: rankings.benched.length, generatedAt: rankings.generatedAt });
  } catch {
    return json({ ok: false, error: 'rankings_not_saved' }, 502);
  }
}
