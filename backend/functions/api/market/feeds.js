import { corsHeaders, rateLimit, clientKey, error } from '../../_lib/http.js';
import { fxFeedHealthShared } from '../../_lib/fx-feed.js';
import { snapshot } from '../../_lib/feed-breaker.js';
import { ALL_RETEST_AGENTS, retestDependencies } from '../../_lib/fx-break-retest.js';

/**
 * GET /api/market/feeds. Feed health for the FX retest agents, without calling any provider: the dependency audit per agent,
 * which providers are configured, which feeds are cooling down and why. An agent whose rate feed has no configured provider
 * is reported `blocked_no_provider` up front instead of failing on every scan.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`feeds:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const now = Date.now();
  const fx = await fxFeedHealthShared(env, now);
  const failing = new Map(snapshot(now).filter((f) => f.retryInMs > 0).map((f) => [f.key, f]));
  const agents = ALL_RETEST_AGENTS.map((agent) => {
    const deps = retestDependencies(agent);
    const cooling = failing.get(`fxbr:${agent.id}`);
    const needsFx = deps.fx.length > 0;
    const state = cooling ? 'data_unavailable' : needsFx && !fx.anyProviderConfigured ? 'blocked_no_provider' : 'ready_to_scan';
    return { agentId: agent.id, symbol: agent.symbol, contract: agent.contract, dependencies: deps, state,
      ...(cooling ? { reason: cooling.reason, retryInMs: cooling.retryInMs } : {}) };
  });
  return new Response(JSON.stringify({ ok: true, checkedAt: now, bitgetSymbols: [...new Set(ALL_RETEST_AGENTS.map((a) => a.contract))], fx, agents }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors },
  });
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
