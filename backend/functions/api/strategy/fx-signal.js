import { corsHeaders, error, json, rateLimit, clientKey } from '../../_lib/http.js';
import { FX_RETEST_AGENTS, evaluateFxBreakRetest } from '../../_lib/fx-break-retest.js';
import { isValidSymbol, normalizeBitgetKlines } from '../../_lib/exchanges.js';
import { requireUser } from '../../_lib/auth.js';
import { allowedSymbolsFor } from '../../_lib/trading-universe.js';
import { isAgentSelected } from '../../_lib/selected-scope.js';

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`fx-signal:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const symbol = String(body?.symbol || '').toUpperCase();
  const agent = FX_RETEST_AGENTS.find(x => x.symbol === symbol);
  if (!agent) return error(400, 'unsupported_fx_agent');
  if (!isValidSymbol(symbol)) return error(400, 'invalid_symbol');

  // Only a pair the caller has selected may be analysed. Nothing is fetched or evaluated for any other pair.
  const user = await requireUser(request, env);
  const allowed = await allowedSymbolsFor(env, user?.uid);
  if (!isAgentSelected(agent, allowed)) {
    return json({ ok: false, error: 'symbol_not_in_trading_universe', symbol, allowedSymbols: allowed,
      message: `${symbol} is not selected, so it is not analysed. Selected: ${allowed.join(', ') || 'none'}.` }, 422, cors);
  }

  const contract = agent.contract;
  const base = env.BITGET_PUBLIC_BASE_URL || 'https://api.bitget.com';
  try {
    const [m15res, h1res] = await Promise.all([
      fetch(`${base}/api/v2/mix/market/candles?symbol=${contract}&productType=USDT-FUTURES&granularity=15m&limit=220`),
      fetch(`${base}/api/v2/mix/market/candles?symbol=${contract}&productType=USDT-FUTURES&granularity=1H&limit=400`),
    ]);
    if (!m15res.ok || !h1res.ok) return error(502, 'market_data_unavailable');
    const [m15body, h1body] = await Promise.all([m15res.json(), h1res.json()]);
    const candles15m = normalizeBitgetKlines(m15body);
    const candles1h = normalizeBitgetKlines(h1body);
    if (!candles15m || !candles1h) return error(502, 'invalid_market_data');
    const now = Date.now();
    const completed = (bars, duration) => bars.filter(c => c.t + duration <= now);
    const result = evaluateFxBreakRetest({
      symbol, candles15m: completed(candles15m, 15*60*1000),
      candles1h: completed(candles1h, 60*60*1000),
    });
    return json({ ...result, agentId: agent.id, contract, execution: 'SIGNAL_ONLY_NOT_ORDERED', marketFeed: 'Bitget USDT-Futures' }, 200, cors);
  } catch {
    return error(502, 'market_data_unreachable');
  }
}
export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
