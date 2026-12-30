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
  return TRADING_SYMBOLS.filter((symbol) => list.some((value) => canonicalSymbol(value) === symbol));
}
/** Server order authority is limited to the approved FX and Gold contracts. */
export async function allowedSymbolsFor(env, uid) {
  try {
    const row = await env?.LEDGER_DB?.prepare?.('SELECT symbols_json FROM user_trading_pairs WHERE uid = ?1').bind(uid).first();
    if (!row?.symbols_json) return [...TRADING_SYMBOLS];
    const saved = JSON.parse(row.symbols_json);
    return normalizeSymbols(saved) ?? [...TRADING_SYMBOLS];
  } catch {
    return [...TRADING_SYMBOLS];
  }
}
export async function allowedSymbolsForSignals(env) {
  try {
    const rows = await env?.LEDGER_DB?.prepare?.('SELECT symbols_json FROM user_trading_pairs').all();
    const records = rows?.results || [];
    if (!records.length) return [...TRADING_SYMBOLS];
    const selected = new Set();
    for (const row of records) {
      let parsed;
      try { parsed = JSON.parse(row.symbols_json || '[]'); } catch { continue; }
      for (const symbol of normalizeSymbols(parsed) || []) selected.add(symbol);
    }
    return TRADING_SYMBOLS.filter((symbol) => selected.has(symbol));
  } catch {
    return [...TRADING_SYMBOLS];
  }
}
export function isTradableSymbol(symbol, allowed = TRADING_SYMBOLS) {
  const value = canonicalSymbol(symbol);
  return TRADING_SYMBOLS.includes(value) && Array.isArray(allowed) && allowed.some((candidate) => canonicalSymbol(candidate) === value);
}
export function symbolRejection(symbol, _allowed = TRADING_SYMBOLS) {
  const shown = String(symbol ?? '').slice(0, 24) || 'This symbol';
  return { ok: false, error: 'symbol_not_in_trading_universe', allowedSymbols: [...TRADING_SYMBOLS],
    message: `${shown} is not tradable. JP SIGMA FX supports ${TRADING_SYMBOLS.join(', ')}.` };
}
