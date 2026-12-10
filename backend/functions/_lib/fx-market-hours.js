// Spot FX trades from Sunday 17:00 to Friday 17:00 New York time. Candle freshness must be counted in market-open time,
// otherwise every weekend (and the first bars after the Sunday open) looks like a broken provider.
// Public holidays are not modelled: a holiday shows as a stale feed, which blocks entries.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NY_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' });

/** 17:00 New York on the UTC calendar day that starts at `midnight` (21:00 or 22:00 UTC, following US daylight saving). */
function fivePmNewYork(midnight) {
  const summer = midnight + 21 * HOUR;
  return Number(NY_HOUR.format(summer)) === 17 ? summer : summer + HOUR;
}

/** Weekend closures [from, to) that can overlap the range. */
function closures(from, to) {
  const out = [];
  for (let day = Math.floor(from / DAY) * DAY - 3 * DAY; day <= to; day += DAY) {
    if (new Date(day).getUTCDay() !== 5) continue;
    out.push([fivePmNewYork(day), fivePmNewYork(day + 2 * DAY)]);
  }
  return out;
}

export const isFxMarketOpen = (now = Date.now()) => !closures(now, now).some(([a, b]) => now >= a && now < b);

/** Milliseconds between `from` and `to` during which the FX market was open. Ranges over 30 days are returned unreduced. */
export function fxOpenMsBetween(from, to) {
  if (!(to > from)) return 0;
  if (to - from > 30 * DAY) return to - from;
  return closures(from, to).reduce((open, [a, b]) => open - Math.max(0, Math.min(b, to) - Math.max(a, from)), to - from);
}
