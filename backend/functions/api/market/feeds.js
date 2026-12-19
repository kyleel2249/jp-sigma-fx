import { corsHeaders, rateLimit, clientKey, error } from '../../_lib/http.js';
import { fxFeedHealthShared } from '../../_lib/fx-feed.js';

/**
 * GET /api/market/feeds. The retired FX retest-agent catalogue is not exposed by the dedicated GBPUSDUSDT app.
 * This endpoint reports only the executable perpetual and the health of the Bitget candle feed, the only market-data source.
 */
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`feeds:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const now = Date.now();
  const fx = await fxFeedHealthShared(env, now);
  return new Response(JSON.stringify({
    ok: true,
    checkedAt: now,
    bitgetSymbols: ['GBPUSDUSDT'],
    fx,
    agents: [],
    retiredAgentCount: 0,
    note: 'Only GBPUSDUSDT perpetual is tradable. All market data comes from Bitget USDT-FUTURES. Legacy 15m/1h retest agents are disabled.'
  }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors },
  });
}

export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
