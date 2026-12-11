// Spot FX trades from Sunday 17:00 to Friday 17:00 New York time. Candle freshness must be counted in market-open time,
// otherwise every weekend (and the first bars after the Sunday open) looks like a broken provider.
// The two full-day interbank closures, Christmas Day and New Year's Day, are modelled the same way (17:00 New York the day
// before to 17:00 New York that day). Other public holidays are not modelled: they show as a stale feed, which blocks entries.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NY_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' });

/** 17:00 New York on the UTC calendar day that starts at `midnight` (21:00 or 22:00 UTC, following US daylight saving). */
function fivePmNewYork(midnight) {
  const summer = midnight + 21 * HOUR;
  return Number(NY_HOUR.format(summer)) === 17 ? summer : summer + HOUR;
}

/** Christmas Day and New Year's Day closures [from, to) for every year the range touches. */
function holidayClosures(from, to) {
  const out = [];
  for (let year = new Date(from - 2 * DAY).getUTCFullYear(); year <= new Date(to + 2 * DAY).getUTCFullYear(); year++) {
    for (const [month, day] of [[11, 25], [0, 1]]) {
      const midnight = Date.UTC(year, month, day);
      out.push([fivePmNewYork(midnight - DAY), fivePmNewYork(midnight)]);
    }
  }
  return out;
}

/** Weekend and holiday closures [from, to) that can overlap the range, merged so no closed hour is counted twice. */
function closures(from, to) {
  const raw = [];
  for (let day = Math.floor(from / DAY) * DAY - 3 * DAY; day <= to; day += DAY) {
    if (new Date(day).getUTCDay() !== 5) continue;
    raw.push([fivePmNewYork(day), fivePmNewYork(day + 2 * DAY)]);
  }
  raw.push(...holidayClosures(from, to));
  raw.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of raw) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
  }
  return merged;
}

/** The closure in force at `now` ([from, to) and whether it is a holiday), or null when the market is open. */
export function fxClosureAt(now = Date.now()) {
  const hit = closures(now, now).find(([a, b]) => now >= a && now < b);
  if (!hit) return null;
  const holiday = holidayClosures(now, now).some(([a, b]) => now >= a && now < b);
  return { from: hit[0], to: hit[1], reason: holiday ? 'holiday' : 'weekend' };
}

export const isFxMarketOpen = (now = Date.now()) => !closures(now, now).some(([a, b]) => now >= a && now < b);

/** Milliseconds between `from` and `to` during which the FX market was open. Ranges over 30 days are returned unreduced. */
export function fxOpenMsBetween(from, to) {
  if (!(to > from)) return 0;
  if (to - from > 30 * DAY) return to - from;
  return closures(from, to).reduce((open, [a, b]) => open - Math.max(0, Math.min(b, to) - Math.max(a, from)), to - from);
}
