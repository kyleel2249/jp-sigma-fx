// Single source of truth for what the bots and agents may trade: Tether Gold (XAUT), Solana (SOL) and Sophon (SOPH).
// Deliberately hard-coded rather than read from the environment so a stale Cloudflare or GitHub variable can never widen it.
export const TRADING_SYMBOLS = Object.freeze(['XAUTUSDT', 'SOLUSDT', 'SOPHUSDT']);

/** Twelve Data symbols for market context. These are the traded assets themselves, not correlated markets. */
export const CONTEXT_SYMBOLS = Object.freeze(['XAUT/USD', 'SOL/USD', 'SOPH/USD']);

export function isTradableSymbol(symbol) {
  return TRADING_SYMBOLS.includes(String(symbol ?? '').trim().toUpperCase());
}

export function symbolRejection(symbol) {
  const shown = String(symbol ?? '').slice(0, 24) || 'This symbol';
  return {
    ok: false,
    error: 'symbol_not_in_trading_universe',
    allowedSymbols: [...TRADING_SYMBOLS],
    message: `${shown} is not tradable: bots and agents may trade only XAUT, SOL and SOPH (${TRADING_SYMBOLS.join(', ')}).`,
  };
}
