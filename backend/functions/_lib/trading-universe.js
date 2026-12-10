// What may be traded: each user's own selection of USDT perpetuals, saved by the app. Until a user saves one it is
// Tether Gold (XAUT), Solana (SOL) and Sophon (SOPH). Never read from the environment, so a stale variable cannot widen it.
// Bitget lists GBP/USD as GBPUSDUSDT; a plain GBPUSDT contract does not exist (the exchange answers HTTP 400).
export const TRADING_SYMBOLS = Object.freeze(['GBPUSDUSDT']);

/** Older saved selections and callers used GBPUSDT; it means the GBPUSDUSDT contract. */
export function canonicalSymbol(symbol) {
  const text = String(symbol ?? '').trim().toUpperCase();
  return text === 'GBPUSDT' ? 'GBPUSDUSDT' : text;
}
export const MAX_SELECTED_SYMBOLS = 100;

export const FOREX_FIAT_BASES = Object.freeze([
  'USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD','SGD','HKD','CNH','CNY',
  'TRY','MXN','ZAR','BRL','PLN','SEK','NOK','DKK','HUF','CZK','RON','THB'
]);

export function isForexPerpetualSymbol(symbol) {
  const value = String(symbol ?? '').trim().toUpperCase();
  if (!value.endsWith('USDT')) return false;
  const base = value.slice(0, -4);
  return FOREX_FIAT_BASES.includes(base) || (base.length === 6 && base.slice(0, 3) !== base.slice(3) && FOREX_FIAT_BASES.includes(base.slice(0, 3)) && FOREX_FIAT_BASES.includes(base.slice(3)));
}

/** Twelve Data symbols for market context. These are the default assets, not correlated markets. */
export const CONTEXT_SYMBOLS = Object.freeze(['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'USD/CHF', 'USD/CAD']);

const FORMAT = /^[A-Z0-9]{2,16}USDT$/;

/** Twelve Data pair for a USDT perpetual ("1000PEPEUSDT" is "PEPE/USD"); null when the text is not a contract. */
export function toMarketSymbol(contract) {
  const text = String(contract ?? '').trim().toUpperCase();
  if (!FORMAT.test(text) || !isForexPerpetualSymbol(text)) return null;
  const base = text.slice(0, -4);
  return base.length === 6 ? `${base.slice(0, 3)}/${base.slice(3)}` : `${base}/USD`;
}

/** The cleaned list, or null when the input is not a valid selection. An empty list is valid and means "trade nothing". */
export function normalizeSymbols(list) {
  if (!Array.isArray(list) || list.length > MAX_SELECTED_SYMBOLS) return null;
  const out = [...new Set(list.map(canonicalSymbol))];
  return out.every((s) => FORMAT.test(s) && isForexPerpetualSymbol(s)) ? out : null;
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

/** Gold contracts that Gold agents may paper trade whether or not they are selected. Never widens Live. */
// XAUUSDT is not listed on Bitget and is never requested; every Gold agent orders the XAUT contract.
export const DEMO_GOLD_CONTRACTS = Object.freeze(['XAUTUSDT']);

export function withDemoGold(allowed, _body) {
  return [...allowed];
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
