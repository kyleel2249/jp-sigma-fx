import { clientKey, corsHeaders, error, json, rateLimit } from '../../_lib/http.js';
import { requireUser } from '../../_lib/auth.js';
import { closeDemoPosition, demoSnapshot } from '../../_lib/demo-execution.js';
import { fetchDemoQuotes } from '../../_lib/demo-quotes.js';

async function processDemoTakeProfits(db, uid, env) {
  const open = await db.prepare("SELECT position_id, symbol, side, take_profit_price FROM demo_positions WHERE uid = ? AND status = 'OPEN'").bind(uid).all();
  const rows = open?.results || [];
  const quotes = await fetchDemoQuotes(rows);
  for (const position of rows) {
    const quote = quotes.get(position.symbol);
    if (!quote || position.take_profit_price == null) continue;
    const target = Number(position.take_profit_price);
    const reached = position.side === 'LONG' ? quote.bid >= target : quote.ask <= target;
    if (reached) await closeDemoPosition({ db, uid, positionId: position.position_id, quote, env, now: Date.now() });
  }
  return quotes;
}
export async function onRequestGet({ request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`demo-state:${clientKey(request)}`, 60, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);
  if (!env.LEDGER_DB) return json({ ok: false, mode: 'demo', error: 'demo_ledger_not_bound' }, 503, cors);
  try {
    const quotes = await processDemoTakeProfits(env.LEDGER_DB, auth.uid, env);
    return json(await demoSnapshot({ db: env.LEDGER_DB, uid: auth.uid, quotes, env }), 200, cors);
  }
  catch { return json({ ok: false, mode: 'demo', error: 'demo_ledger_unavailable' }, 503, cors); }
}

export function onRequestOptions({ request, env }) { return new Response(null, { status: 204, headers: corsHeaders(request, env) }); }