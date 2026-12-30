import { clientKey, corsHeaders, error, json, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { closeDemoPosition, demoSnapshot } from '../../_lib/demo-execution.js';

async function processDemoTakeProfits(db, uid, env) {
  const open = await db.prepare("SELECT position_id, symbol, side, take_profit_price FROM demo_positions WHERE uid = ? AND status = 'OPEN' AND take_profit_price IS NOT NULL").bind(uid).all();
  const rows = open?.results || [];
  const quotes = new Map();
  for (const position of rows) {
    let quote = quotes.get(position.symbol);
    if (!quote) {
      try {
        const url = `https://api.bitget.com/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(position.symbol)}`;
        const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
        const payload = await response.json().catch(() => null);
        const row = Array.isArray(payload?.data) ? payload.data[0] : payload?.data;
        const observedAtMs = Number(row?.ts || payload?.requestTime);
        quote = response.ok && payload?.code === '00000' && row ? { bid: Number(row.bidPr), ask: Number(row.askPr), observedAtMs } : null;
      } catch { quote = null; }
      quotes.set(position.symbol, quote);
    }
    if (!quote || !Number.isFinite(quote.observedAtMs)) continue;
    const target = Number(position.take_profit_price);
    const reached = position.side === 'LONG' ? quote.bid >= target : quote.ask <= target;
    if (reached) await closeDemoPosition({ db, uid, positionId: position.position_id, quote, env, now: Date.now() });
  }
}
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`demo-state:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!env.LEDGER_DB) return json({ ok: false, mode: 'demo', error: 'demo_ledger_not_bound' }, 503, cors);
  try {
    await processDemoTakeProfits(env.LEDGER_DB, auth.uid, env);
    return json(await demoSnapshot({ db: env.LEDGER_DB, uid: auth.uid }), 200, cors);
  }
  catch { return json({ ok: false, mode: 'demo', error: 'demo_ledger_unavailable' }, 503, cors); }
}

export function onRequestOptions({ request, env }) { return new Response(null, { status: 204, headers: corsHeaders(request, env) }); }