// Pure helpers for the MT5 order form (no React Native imports so they can be unit-tested with node:test).
export type Mt5Side = 'BUY' | 'SELL';
export interface Mt5Draft { symbol: string; side: Mt5Side; volume: string; stopLoss: string; takeProfit: string }
export interface Mt5Payload { symbol: string; side: Mt5Side; volume: number; stopLoss: number; takeProfit?: number }
export type Mt5Parsed = { ok: true; payload: Mt5Payload } | { ok: false; reason: string };

const SYMBOL = /^[A-Za-z0-9._#-]{3,24}$/;
const plain = (text: string): number => {
  const t = text.trim();
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : Number.NaN;
};

/** Client-side sanity checks for a friendly error. The server re-validates everything and is the authority. */
export function parseMt5Draft(d: Mt5Draft, reference: number | null = null): Mt5Parsed {
  const symbol = d.symbol.trim();
  if (!SYMBOL.test(symbol)) return { ok: false, reason: 'Enter a valid MT5 symbol, for example EURUSD or XAUUSD.' };
  const volume = plain(d.volume);
  if (!(volume > 0)) return { ok: false, reason: 'Volume must be a positive number of lots, for example 0.01.' };
  const stopLoss = plain(d.stopLoss);
  if (!(stopLoss > 0)) return { ok: false, reason: 'A stop-loss price is required.' };
  const hasTarget = d.takeProfit.trim() !== '';
  const takeProfit = hasTarget ? plain(d.takeProfit) : null;
  if (takeProfit !== null && !(takeProfit > 0)) return { ok: false, reason: 'Take-profit must be a positive price or left empty.' };
  if (reference !== null && reference > 0) {
    if (d.side === 'BUY' ? stopLoss >= reference : stopLoss <= reference) return { ok: false, reason: 'For a ' + d.side + ' the stop-loss must be ' + (d.side === 'BUY' ? 'below' : 'above') + ' the current price.' };
    if (takeProfit !== null && (d.side === 'BUY' ? takeProfit <= reference : takeProfit >= reference)) return { ok: false, reason: 'For a ' + d.side + ' the take-profit must be ' + (d.side === 'BUY' ? 'above' : 'below') + ' the current price.' };
  }
  return { ok: true, payload: { symbol, side: d.side, volume, stopLoss, ...(takeProfit !== null ? { takeProfit } : {}) } };
}

/** Idempotency key (8-64 chars of A-Z a-z 0-9 _ -). Keep it across retries of the SAME ticket after a timeout. */
export function newMt5ClientOrderId(now: number = Date.now(), random: () => number = Math.random): string {
  return ('mt5-' + now.toString(36) + '-' + random().toString(36).slice(2, 10).padEnd(6, '0')).slice(0, 40);
}

export function mt5StateLabel(state: string): string {
  switch (state) {
    case 'SUBMITTING': return 'SENDING';
    case 'FILLED': return 'OPEN';
    case 'REJECTED': return 'REJECTED';
    case 'UNKNOWN': return 'UNCERTAIN: CHECK MT5';
    case 'CLOSED': return 'CLOSED';
    default: return state;
  }
}
