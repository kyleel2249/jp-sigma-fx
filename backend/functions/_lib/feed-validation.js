// A feed must be proven good before an agent may use it. Every check returns a machine-readable reason so a missing or
// broken feed is reported as DATA problem, never as "no trading opportunity".
export const INTERVAL_MS = Object.freeze({ '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 });

const finite = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * Validates completed OHLCV candles: finite, positive, ordered, internally consistent, enough history and fresh.
 * `now` and `maxStaleBars` make the freshness check deterministic in tests. Staleness is measured against `maxStaleBars`
 * whole bars (default 3). Session markets pass `ageOf` to leave closed hours out (see fx-market-hours.js).
 */
export function validateCandles(candles, { interval, minBars = 1, maxStaleBars = 3, now = Date.now(), requirePositive = true, ageOf = (t, at) => at - t } = {}) {
  const barMs = INTERVAL_MS[interval];
  if (!barMs) return { ok: false, reason: 'unsupported_interval' };
  if (!Array.isArray(candles) || candles.length === 0) return { ok: false, reason: 'no_candles' };
  let previous = -Infinity;
  for (const c of candles) {
    if (!c || !['t', 'o', 'h', 'l', 'c'].every((k) => finite(c[k]))) return { ok: false, reason: 'non_numeric_candle' };
    if (requirePositive && !(c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0)) return { ok: false, reason: 'non_positive_price' };
    if (c.h < Math.max(c.o, c.c, c.l) || c.l > Math.min(c.o, c.c, c.h)) return { ok: false, reason: 'inconsistent_ohlc' };
    if (c.t <= previous) return { ok: false, reason: 'unordered_or_duplicate_timestamps' };
    previous = c.t;
  }
  if (candles.length < minBars) return { ok: false, reason: 'insufficient_history', have: candles.length, need: minBars };
  const last = candles[candles.length - 1];
  const ageMs = ageOf(last.t, now);
  if (ageMs > (maxStaleBars + 1) * barMs) return { ok: false, reason: 'stale_feed', lastBarAt: last.t, ageMs };
  return { ok: true, count: candles.length, lastBarAt: last.t };
}

/** Keeps only candles that have closed, so an agent never trades a forming bar. */
export const closedCandles = (candles, interval, now = Date.now()) =>
  (Array.isArray(candles) ? candles : []).filter((c) => c.t + (INTERVAL_MS[interval] || 0) <= now);

/** True when `a` and `b` share their newest bar time, so a cross-rate series can be built from them. */
export const newestBarsAligned = (a, b) => Boolean(a?.length && b?.length && a[a.length - 1].t === b[b.length - 1].t);
