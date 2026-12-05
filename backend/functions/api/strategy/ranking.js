import { requireUser } from '../../_lib/auth.js';
import { loadRankings } from '../../_lib/strategy-rankings.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

/**
 * GET /api/strategy/ranking: the latest weekend ranking for the signed-in app. Orders sent straight from the phone never
 * reach /api/orders, so the app reads this and applies the same best-strategies-only rule itself.
 * bootstrapping = no ranking has been published yet (nothing is benched).
 */
export async function onRequestGet({ request, env }) {
  const auth = await requireUser(request, env);
  if (auth.error) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!env?.LEDGER_DB || typeof env.LEDGER_DB.prepare !== 'function') return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);
  try {
    const rankings = await loadRankings(env.LEDGER_DB);
    return json({
      ok: true,
      bootstrapping: !rankings?.generatedAt,
      generatedAt: Number(rankings?.generatedAt) || 0,
      eligible: (rankings?.eligible || []).map((e) => ({ strategyId: e.strategyId, symbol: e.symbol })),
    });
  } catch {
    return json({ ok: false, error: 'rankings_unavailable' }, 502);
  }
}
