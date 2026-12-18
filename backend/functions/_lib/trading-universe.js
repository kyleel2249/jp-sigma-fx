// Single-instrument boundary. No environment variable or persisted selection may widen it.
export const TRADING_SYMBOLS = Object.freeze(['GBPUSDUSDT']);
export const ONLY_TRADING_SYMBOL = 'GBPUSDUSDT';
const LEGACY_CONTRACT_ALIASES = Object.freeze({ GBPUSDT: ONLY_TRADING_SYMBOL });
export function canonicalSymbol(symbol) {
  const text = String(symbol ?? '').trim().toUpperCase();
  return LEGACY_CONTRACT_ALIASES[text] || text;
}
export const MAX_SELECTED_SYMBOLS = 1;
export const FOREX_FIAT_BASES = Object.freeze(['USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD','SGD','HKD','CNH','CNY','TRY','MXN','ZAR','BRL','PLN','SEK','NOK','DKK','HUF','CZK','RON','THB']);
export function isForexPerpetualSymbol(symbol) { return canonicalSymbol(symbol) === ONLY_TRADING_SYMBOL; }
export const CONTEXT_SYMBOLS = Object.freeze(['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'USD/CHF', 'USD/CAD', 'NZD/USD']);
export function toMarketSymbol(contract) {
  return canonicalSymbol(contract) === ONLY_TRADING_SYMBOL ? 'GBP/USD' : null;
}
/** Legacy stored selections are narrowed to the one supported perpetual. */
export function normalizeSymbols(list) {
  if (!Array.isArray(list) || list.length > 100) return null;
  return [ONLY_TRADING_SYMBOL];
}
/** Old persisted selections cannot widen the dedicated system. */
export async function allowedSymbolsFor(_env, _uid) { return [...TRADING_SYMBOLS]; }
export async function allowedSymbolsForSignals(_env) { return [...TRADING_SYMBOLS]; }
export function isTradableSymbol(symbol, _allowed = TRADING_SYMBOLS) {
  return canonicalSymbol(symbol) === ONLY_TRADING_SYMBOL;
}
export function symbolRejection(symbol, _allowed = TRADING_SYMBOLS) {
  const shown = String(symbol ?? '').slice(0, 24) || 'This symbol';
  return { ok: false, error: 'symbol_not_in_trading_universe', allowedSymbols: [...TRADING_SYMBOLS],
    message: `${shown} is not tradable. JP SIGMA FX supports only ${ONLY_TRADING_SYMBOL}.` };
}
