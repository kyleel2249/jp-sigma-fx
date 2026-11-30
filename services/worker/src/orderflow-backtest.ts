import { atr, clamp, ema, type Bar } from "./ta.js";

export interface FlowLiteSignal { side: "BUY" | "SELL"; stop: number; target: number }
const MTF_GROUPS = [{ n: 3, weight: 1 }, { n: 12, weight: 2 }];

/** Aggregates closed bars into groups of `n` ending at bar i (so the newest group is complete). Returns closes oldest to newest. */
export function aggregateCloses(bars: Bar[], i: number, n: number, maxGroups = 60): number[] {
  const out: number[] = [];
  for (let end = i; end >= 0 && out.length < maxGroups; end -= n) out.push(bars[end]!.close);
  return out.reverse();
}
/** +1 up, -1 down, 0 flat: fast EMA above slow and price above fast. Needs 25 aggregated closes. */
export function aggregatedDirection(closes: number[]): -1 | 0 | 1 {
  if (closes.length < 25) return 0;
  const f = ema(closes, 8), s = ema(closes, 21), k = closes.length - 1, px = closes[k]!;
  if (f[k] == null || s[k] == null) return 0;
  return f[k]! > s[k]! && px > f[k]! ? 1 : f[k]! < s[k]! && px < f[k]! ? -1 : 0;
}
const delta = (bars: Bar[], from: number, to: number): { ratio: number; vol: number } => {
  let d = 0, v = 0;
  for (let k = from; k <= to; k++) { const b = bars[k]!; if (b.volume && b.takerBuy !== undefined) { d += 2 * b.takerBuy - b.volume; v += b.volume; } }
  return { ratio: v > 0 ? d / v : 0, vol: v };
};

/** Historical version of the order-flow rules, limited to what exchanges publish history for: taker-buy volume (delta), wick rejection and multi-timeframe trend.
 *  Uses only bars up to i. Returns null when bars lack taker volume (e.g. Bitget). */
export function flowLiteSignal(bars: Bar[], i: number): FlowLiteSignal | null {
  if (i < 30 || bars[i]!.takerBuy === undefined) return null;
  const d5 = delta(bars, i - 4, i), prev = delta(bars, i - 7, i - 3), accel = delta(bars, i - 2, i).ratio - prev.ratio;
  if (d5.vol <= 0) return null;
  const b = bars[i]!, range = b.high - b.low;
  let rejBull = false, rejBear = false;
  if (range > 0 && b.volume !== undefined) {
    let avg = 0; for (let k = i - 20; k < i; k++) avg += bars[k]!.volume ?? 0; avg /= 20;
    const lower = (Math.min(b.open, b.close) - b.low) / range, upper = (b.high - Math.max(b.open, b.close)) / range, pos = (b.close - b.low) / range, vr = avg > 0 ? b.volume / avg : 1;
    rejBull = lower >= 0.55 && pos >= 0.6 && vr >= 1.2; rejBear = upper >= 0.55 && pos <= 0.4 && vr >= 1.2;
  }
  let bias = 0, wsum = 0;
  for (const g of MTF_GROUPS) { bias += g.weight * aggregatedDirection(aggregateCloses(bars, i, g.n)); wsum += g.weight; }
  bias /= wsum;
  const a = atr(bars.slice(0, i + 1), 14);
  if (!a) return null;
  const buy = d5.ratio >= 0.12 && (rejBull || accel > 0.05) && bias >= 0.34 && !rejBear;
  const sell = d5.ratio <= -0.12 && (rejBear || accel < -0.05) && bias <= -0.34 && !rejBull;
  if (!buy && !sell) return null;
  const lows = Math.min(bars[i]!.low, bars[i - 1]!.low, bars[i - 2]!.low), highs = Math.max(bars[i]!.high, bars[i - 1]!.high, bars[i - 2]!.high);
  const entry = b.close;
  if (buy) { const stop = Math.min(lows - 0.25 * a, entry - a); const r = entry - stop; return r > 0 ? { side: "BUY", stop, target: entry + 2 * r } : null; }
  const stop = Math.max(highs + 0.25 * a, entry + a), r = stop - entry;
  return r > 0 ? { side: "SELL", stop, target: entry - 2 * r } : null;
}
export const flowLiteStrength = (ratio: number): number => clamp(Math.abs(ratio) / 0.35, 0, 1);
