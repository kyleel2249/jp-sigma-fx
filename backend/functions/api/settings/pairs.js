import { requireUser } from '../../_lib/auth.js';
import { clientKey, json, rateLimit } from '../../_lib/http.js';
import { allowedSymbolsFor, canonicalSymbol, normalizeSymbols, ONLY_TRADING_SYMBOL } from '../../_lib/trading-universe.js';

/** GET returns the signed-in user's tradable pairs. POST { symbols: [...] } replaces them. */
export async function onRequestGet({ request, env }) {
  const user = await requireUser(request, env);
  if (user.error) return json({ ok: false, error: user.error }, 401);
  return json({ ok: true, symbols: await allowedSymbolsFor(env, user.uid) });
}

export async function onRequestPost({ request, env }) {
  const user = await requireUser(request, env);
  if (user.error) return json({ ok: false, error: user.error }, 401);
  if (!rateLimit(`pairs:${clientKey(request)}`, 60, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  const requested = body?.symbols;
  if (!Array.isArray(requested) || requested.length > 100 ||
      requested.some((value) => typeof value !== 'string' || !value.trim() || canonicalSymbol(value) !== ONLY_TRADING_SYMBOL)) {
    return json({ ok: false, error: 'instrument_not_in_dedicated_universe', allowedSymbols: [ONLY_TRADING_SYMBOL] }, 400);
  }
  const symbols = normalizeSymbols(requested);
  if (!symbols) return json({ ok: false, error: 'invalid_symbols' }, 400);
  if (!env.LEDGER_DB?.prepare) return json({ ok: false, error: 'database_unavailable' }, 503);
  try {
    await env.LEDGER_DB.prepare(`INSERT INTO user_trading_pairs (uid, symbols_json, updated_at) VALUES (?1, ?2, ?3)
      ON CONFLICT(uid) DO UPDATE SET symbols_json = excluded.symbols_json, updated_at = excluded.updated_at`)
      .bind(user.uid, JSON.stringify(symbols), Date.now()).run();
  } catch {
    return json({ ok: false, error: 'save_failed' }, 503);
  }
  return json({ ok: true, symbols });
}
