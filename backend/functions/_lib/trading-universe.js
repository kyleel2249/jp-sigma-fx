// Explicit two-instrument boundary. No environment variable or persisted selection may widen it.
export const TRADING_SYMBOLS = Object.freeze(['GBPUSDUSDT', 'XAUUSDT']);
export const ONLY_TRADING_SYMBOL = 'GBPUSDUSDT';
export const GOLD_TRADING_SYMBOL = 'XAUUSDT';
const FORMAT = /^[A-Z]{3,12}USDT$/;
const LEGACY_CONTRACT_ALIASES = Object.freeze({ GBPUSDT: ONLY_TRADING_SYMBOL });
export function canonicalSymbol(symbol) {
  const text = String(symbol ?? '').trim().toUpperCase();
  return LEGACY_CONTRACT_ALIASES[text] || text;
}
export const MAX_SELECTED_SYMBOLS = 2;
export const FOREX_FIAT_BASES = Object.freeze(['USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD','SGD','HKD','CNH','CNY','TRY','MXN','ZAR','BRL','PLN','SEK','NOK','DKK','HUF','CZK','RON','THB']);
const CONTEXT_CONTRACT_ALIASES = Object.freeze({ EURUSDT: 'EURUSDUSDT', BRLUSDT: 'USDBRLUSDT' });
export function isForexPerpetualSymbol(symbol) { return TRADING_SYMBOLS.includes(canonicalSymbol(symbol)); }
export const CONTEXT_SYMBOLS = Object.freeze(['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'USD/CHF', 'USD/CAD', 'NZD/USD']);
function isContextForexPerpetual(symbol) {
  const raw = String(symbol ?? '').trim().toUpperCase();
  const value = CONTEXT_CONTRACT_ALIASES[raw] || canonicalSymbol(raw);
  if (!value.endsWith('USDT')) return false;
  const pair = value.slice(0, -4);
  return pair.length === 6 && pair.slice(0, 3) !== pair.slice(3) &&
    FOREX_FIAT_BASES.includes(pair.slice(0, 3)) && FOREX_FIAT_BASES.includes(pair.slice(3));
}
export function toMarketSymbol(contract) {
  const raw = String(contract ?? '').trim().toUpperCase();
  const text = CONTEXT_CONTRACT_ALIASES[raw] || canonicalSymbol(raw);
  if (FORMAT.test(text) && (FOREX_FIAT_BASES.includes(text.slice(0, -4)) || isContextForexPerpetual(text))) {
    const base = text.slice(0, -4);
    return base.length === 6 ? `${base.slice(0, 3)}/${base.slice(3)}` : `${base}/USD`;
  }
  const code = String(contract ?? '').trim().toUpperCase().replace('/', '').replace(/\.[A-Z0-9]{1,6}$/, '');
  return /^[A-Z]{6}$/.test(code) && code.slice(0, 3) !== code.slice(3) &&
    FOREX_FIAT_BASES.includes(code.slice(0, 3)) && FOREX_FIAT_BASES.includes(code.slice(3))
    ? `${code.slice(0, 3)}/${code.slice(3)}` : null;
}
/** Legacy stored selections are narrowed to the approved FX and Gold perpetuals. */
export function normalizeSymbols(list) {
  if (!Array.isArray(list) || list.length > 100) return null;
  return TRADING_SYMBOLS.filter((symbol) => !Array.isArray(list) || list.length === 0 || list.some((value) => canonicalSymbol(value) === symbol));
}
/** Server order authority is limited to the approved FX and Gold contracts. */
export async function allowedSymbolsFor(_env, _uid) { return [...TRADING_SYMBOLS]; }
export async function allowedSymbolsForSignals(_env) { return [...TRADING_SYMBOLS]; }
export function isTradableSymbol(symbol, _allowed = TRADING_SYMBOLS) {
  return TRADING_SYMBOLS.includes(canonicalSymbol(symbol));
}
export function symbolRejection(symbol, _allowed = TRADING_SYMBOLS) {
  const shown = String(symbol ?? '').slice(0, 24) || 'This symbol';
  return { ok: false, error: 'symbol_not_in_trading_universe', allowedSymbols: [...TRADING_SYMBOLS],
    message: `${shown} is not tradable. JP SIGMA FX supports ${TRADING_SYMBOLS.join(', ')}.` };
}
