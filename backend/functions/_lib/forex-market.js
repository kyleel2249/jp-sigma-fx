import { isForexBitgetPerpetual } from './forex-policy.js';

/**
 * Which Bitget USDT perpetuals JP SIGMA FX lists. Only forex contracts are listed, scanned or offered to the bots and
 * agents: crypto, metals (XAU, XAUT), indices and every other non-forex product are left out.
 * USD quoted in USDT is a stablecoin peg, not a currency pair, so it is not listed either.
 * Bitget forex CFDs are listed separately by /api/market/forex-instruments (see bitget-cfd.js).
 */
const NOT_FOREX = new Set(['USDUSDT']);

export function isListedForexPerpetual(symbol) {
  const value = String(symbol ?? '').trim().toUpperCase();
  return !NOT_FOREX.has(value) && isForexBitgetPerpetual(value);
}

export const FOREX_ONLY_ERROR = 'forex_pairs_only';
