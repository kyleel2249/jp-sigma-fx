import { corsHeaders, error, json, rateLimit, clientKey } from '../../_lib/http.js';
import { GOLD_AGENTS, evaluateGoldBreakoutRetest } from '../../_lib/gold-breakout-retest.js';
import { isValidSymbol, normalizeBitgetKlines } from '../../_lib/exchanges.js';

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`gold-signal:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  let body;
  try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  const symbol = String(body?.symbol || '').toUpperCase();
  const agent = GOLD_AGENTS.find(x => x.symbol === symbol);
  if (!agent) return error(400, 'unsupported_gold_agent');
  if (!isValidSymbol(symbol)) return error(400, 'invalid_symbol');

  // Current backend market adapter is USDT perpetual only. Only XAUTUSDT can be requested
  // against that feed; spot/FX/CFD symbols must use a separately verified venue/data adapter.
  if (symbol !== 'XAUTUSDT') return error(422, 'instrument_not_supported_by_current_market_adapter');
  const base = env.BITGET_PUBLIC_BASE_URL || 'https://api.bitget.com';
  try {
    const [m15res, h1res] = await Promise.all([
      fetch(`${base}/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=15m&limit=220`),
      fetch(`${base}/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=1H&limit=260`),
    ]);
    if (!m15res.ok || !h1res.ok) return error(502, 'market_data_unavailable');
    const [m15body, h1body] = await Promise.all([m15res.json(), h1res.json()]);
    const candles15m = normalizeBitgetKlines(m15body);
    const candles1h = normalizeBitgetKlines(h1body);
    if (!candles15m || !candles1h) return error(502, 'invalid_market_data');
    const now = Date.now();
    const completed = (bars, duration) => bars.filter(c => c.t + duration <= now);
    const result = evaluateGoldBreakoutRetest({
      symbol, candles15m: completed(candles15m, 15*60*1000),
      candles1h: completed(candles1h, 60*60*1000),
      state: body?.state || {},
    });
    return json({ ...result, agentId: agent.id, execution: 'SIGNAL_ONLY_NOT_ORDERED', marketFeed: 'Bitget USDT-Futures' }, 200, cors);
  } catch {
    return error(502, 'market_data_unreachable');
  }
}
export function onRequestOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
