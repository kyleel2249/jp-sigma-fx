// What may be traded: each user's own selection of USDT perpetuals, saved by the app. Until a user saves one it is
// Tether Gold (XAUT), Solana (SOL) and Sophon (SOPH). Never read from the environment, so a stale variable cannot widen it.
export const TRADING_SYMBOLS = Object.freeze(['XAUTUSDT', 'SOLUSDT', 'SOPHUSDT']);
export const MAX_SELECTED_SYMBOLS = 40;

/** Twelve Data symbols for market context. These are the default assets, not correlated markets. */
export const CONTEXT_SYMBOLS = Object.freeze(['XAUT/USD', 'SOL/USD', 'SOPH/USD']);

const FORMAT = /^[A-Z0-9]{2,16}USDT$/;

/** The cleaned list, or null when the input is not a valid selection. An empty list is valid and means "trade nothing". */
export function normalizeSymbols(list) {
  if (!Array.isArray(list) || list.length > MAX_SELECTED_SYMBOLS) return null;
  const out = [...new Set(list.map((s) => String(s).trim().toUpperCase()))];
  return out.every((s) => FORMAT.test(s)) ? out : null;
}

/** The user's saved selection; the default when none is saved. An unreadable selection allows nothing. */
export async function allowedSymbolsFor(env, uid) {
  if (!uid || !env?.LEDGER_DB?.prepare) return [...TRADING_SYMBOLS];
  try {
    const row = await env.LEDGER_DB.prepare('SELECT symbols_json FROM user_trading_pairs WHERE uid = ?1').bind(uid).first();
    if (!row?.symbols_json) return [...TRADING_SYMBOLS];
    return normalizeSymbols(JSON.parse(row.symbols_json)) ?? [];
  } catch (error) {
    return /no such table/i.test(String(error?.message || error)) ? [...TRADING_SYMBOLS] : [];
  }
}

export function isTradableSymbol(symbol, allowed = TRADING_SYMBOLS) {
  return allowed.includes(String(symbol ?? '').trim().toUpperCase());
}

export function symbolRejection(symbol, allowed = TRADING_SYMBOLS) {
  const shown = String(symbol ?? '').slice(0, 24) || 'This symbol';
  return {
    ok: false,
    error: 'symbol_not_in_trading_universe',
    allowedSymbols: [...allowed],
    message: `${shown} is not selected for trading. Selected: ${allowed.join(', ') || 'none'}.`,
  };
}
