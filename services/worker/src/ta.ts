// Shared technical-analysis primitives (kept free of other module imports to avoid cycles).
export interface Bar { time: number; open: number; high: number; low: number; close: number; volume?: number; takerBuy?: number }

/** Exponential moving average seeded with the SMA of the first `period` values; warm-up entries are null. */
export function ema(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = values.map(() => null);
  if (!Number.isInteger(period) || period < 1 || values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) { prev = values[i]! * k + prev * (1 - k); out[i] = prev; }
  return out;
}

/** Average true range (simple mean of the last `period` true ranges), in price units. Null without enough bars. */
export function atr(bars: Bar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  let sum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const b = bars[i]!, pc = bars[i - 1]!.close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  return sum / period;
}
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
