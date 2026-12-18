// What may be traded: each user's own selection of FX perpetuals, saved by the app. Until a user saves one it is
// GBP/USD. Never read from the environment, so a stale variable cannot widen it.
// Bitget lists GBP/USD as GBPUSDUSDT; a plain GBPUSDT contract does not exist (the exchange answers HTTP 400).
import { FX_CURRENCIES } from './bitget-cfd.js';

export const TRADING_SYMBOLS = Object.freeze(['GBPUSDUSDT']);

/** Legacy short aliases resolve to the exact Bitget FX perpetual contract and its actual quote direction. */
const LEGACY_CONTRACT_ALIASES = Object.freeze({
  GBPUSDT: 'GBPUSDUSDT',
  EURUSDT: 'EURUSDUSDT',
  BRLUSDT: 'USDBRLUSDT',
});
export function canonicalSymbol(symbol) {
  const text = String(symbol ?? '').trim().toUpperCase();
  return LEGACY_CONTRACT_ALIASES[text] || text;
}
export const MAX_SELECTED_SYMBOLS = 100;

export const FOREX_FIAT_BASES = Object.freeze([
  'USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD','SGD','HKD','CNH','CNY',
  'TRY','MXN','ZAR','BRL','PLN','SEK','NOK','DKK','HUF','CZK','RON','THB'
]);

export function isForexPerpetualSymbol(symbol) {
  const value = canonicalSymbol(symbol);
  if (!value.endsWith('USDT')) return false;
  const base = value.slice(0, -4);
  return FOREX_FIAT_BASES.includes(base) || (base.length === 6 && base.slice(0, 3) !== base.slice(3) && FOREX_FIAT_BASES.includes(base.slice(0, 3)) && FOREX_FIAT_BASES.includes(base.slice(3)));
}

/** Twelve Data symbols for market context. These are the default assets, not correlated markets. */
export const CONTEXT_SYMBOLS = Object.freeze(['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'USD/CHF', 'USD/CAD', 'NZD/USD']);

const FORMAT = /^[A-Z0-9]{2,16}USDT$/;

/**
 * Twelve Data pair for anything a user may have selected: a USDT perpetual ("GBPUSDUSDT" is "GBP/USD"), a spot code
 * ("AUDCAD"), the slash form, or a Bitget CFD symbol with its account suffix ("AUDCAD.s"). Null when it is none of these.
 */
export function toMarketSymbol(contract) {
  const text = canonicalSymbol(contract);
  if (FORMAT.test(text) && isForexPerpetualSymbol(text)) {
    const base = text.slice(0, -4);
    return base.length === 6 ? `${base.slice(0, 3)}/${base.slice(3)}` : `${base}/USD`;
  }
  const code = String(contract ?? '').trim().toUpperCase().replace('/', '').replace(/\.[A-Z0-9]{1,6}$/, '');
  return /^[A-Z]{6}$/.test(code) && code.slice(0, 3) !== code.slice(3) && FX_CURRENCIES.has(code.slice(0, 3)) && FX_CURRENCIES.has(code.slice(3))
    ? `${code.slice(0, 3)}/${code.slice(3)}` : null;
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

/**
 * Pairs the signal-only department runner may journal: the defaults plus every pair any account has ticked.
 * It places no orders; each order route still checks the ordering user's own selection.
 */
export async function allowedSymbolsForSignals(env) {
  // The signal runner may inspect only pairs explicitly selected by an account. No default pair is injected.
  const out = new Set();
  try {
    const { results } = await env.LEDGER_DB.prepare('SELECT symbols_json FROM user_trading_pairs LIMIT 500').all();
    for (const row of results || []) {
      try { for (const s of normalizeSymbols(JSON.parse(row.symbols_json)) ?? []) out.add(s); } catch { /* skip a corrupt row */ }
    }
  } catch { /* no table yet: defaults only */ }
  return [...out];
}

export function isTradableSymbol(symbol, allowed = TRADING_SYMBOLS) {
  const contract = canonicalSymbol(symbol);
  return normalizeSymbols(allowed)?.includes(contract) ?? false;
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
