import { clientKey, corsHeaders, error, json, rateLimit } from '../../../_lib/http.js';
import { requireUser } from '../../../_lib/auth.js';
import { closeDemoPosition } from '../../../_lib/demo-execution.js';
import { isTradableSymbol } from '../../../_lib/trading-universe.js';

const BASE = 'https://api.bitget.com';

export async function onRequestPost({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`demo-close:${clientKey(request)}`, 20, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!env.LEDGER_DB) return json({ ok: false, mode: 'demo', error: 'demo_ledger_not_bound' }, 503, cors);
  let body; try { body = await request.json(); } catch { return error(400, 'invalid_json'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return error(400, 'invalid_body');
  if (typeof body.positionId !== 'string' || !body.positionId.startsWith('demo-')) return error(400, 'demo_position_id_invalid');
  try {
    const position = await env.LEDGER_DB.prepare("SELECT symbol FROM demo_positions WHERE uid = ? AND position_id = ? AND status = 'OPEN'").bind(auth.uid, body.positionId).first();
    if (!position || !isTradableSymbol(position.symbol)) return json({ ok: false, mode: 'demo', error: 'demo_position_not_found' }, 404, cors);
    const url = `${BASE}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(position.symbol)}`;
    const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    const payload = await response.json().catch(() => null);
    const row = Array.isArray(payload?.data) ? payload.data[0] : payload?.data;
    if (!response.ok || payload?.code !== '00000' || !row) return json({ ok: false, mode: 'demo', error: 'demo_market_data_unavailable' }, 502, cors);
    const observedAtMs = Number(row.ts || payload.requestTime);
    const result = await closeDemoPosition({ db: env.LEDGER_DB, uid: auth.uid, positionId: body.positionId,
      quote: { bid: Number(row.bidPr), ask: Number(row.askPr), observedAtMs }, env, now: Date.now() });
    return json(result, result.ok ? 200 : (result.status || 422), cors);
  } catch { return json({ ok: false, mode: 'demo', error: 'demo_close_failed' }, 503, cors); }
}

export function onRequestOptions({ request, env }) { return new Response(null, { status: 204, headers: corsHeaders(request, env) }); }