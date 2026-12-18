// Freshness gates for the research jobs (backend/scripts/weekend-research.mjs and backend/scripts/weekend-lab.mjs).
// Pure and deterministic: no network, no files, no clock (the caller passes `now`), no database. It places no orders and
// reads nothing from D1, so it adds no database load.
//
// Two jobs:
//  1. seriesFreshness: is the newest closed candle of a series recent enough to describe the market now? Lag is counted in
//     market-open time (weekends and the Christmas / New Year closures do not count), the same rule the live feed uses.
//  2. pruneForwardEntries: which stored forward-test entries still describe the current universe and rules, which are only
//     waiting for fresh data, and which are stale and must be removed.
import { fxOpenMsBetween } from './fx-market-hours.js';

/** Closed bars the newest candle may trail the newest bar that should exist before a series is treated as stale. */
export const DEFAULT_MAX_STALE_BARS = 4;

/**
 * @param {{bars:Array<{t:number}>, stepMs:number, now:number, maxLagBars?:number}} input
 * @returns {{fresh:boolean,lastBarAt:number|null,lastBarIso:string|null,lagBars:number|null,ageMs:number|null,reason:string|null}}
 */
export function seriesFreshness({ bars, stepMs, now, maxLagBars = DEFAULT_MAX_STALE_BARS }) {
  const step = Number(stepMs);
  const at = Number(now);
  if (!(step > 0) || !Number.isFinite(at)) throw new Error('seriesFreshness needs a positive stepMs and a finite now');
  let lastBarAt = null;
  for (const bar of Array.isArray(bars) ? bars : []) {
    const t = Number(bar?.t);
    if (Number.isFinite(t) && t > 0 && (lastBarAt === null || t > lastBarAt)) lastBarAt = t;
  }
  if (lastBarAt === null) return { fresh: false, lastBarAt: null, lastBarIso: null, lagBars: null, ageMs: null, reason: 'no_bars' };
  // Open time of the newest candle that has already closed at `now`.
  const newestClosedOpen = Math.floor(at / step) * step - step;
  const lagMs = lastBarAt >= newestClosedOpen ? 0 : fxOpenMsBetween(lastBarAt + step, newestClosedOpen + step);
  const lagBars = Math.floor(lagMs / step);
  const fresh = lagBars <= Math.max(0, Number(maxLagBars) || 0);
  return {
    fresh, lastBarAt, lastBarIso: new Date(lastBarAt).toISOString(), lagBars,
    ageMs: Math.max(0, at - (lastBarAt + step)), reason: fresh ? null : 'stale_data',
  };
}

/**
 * Splits stored forward-test entries for one run.
 *  - dropped: the symbol left the research universe, or the rules that produced the entry changed. Its evidence no longer
 *    describes anything that trades, so it is removed.
 *  - paused: the symbol is still in the universe but has no fresh data this run. Its recorded trades are real and kept
 *    untouched; it is simply not extended or given a new verdict until fresh data returns.
 *  - kept: the symbol has fresh data and the entry's rules are current.
 * An entry stored before fingerprints existed (fingerprint undefined) is never dropped for changed rules.
 */
export function pruneForwardEntries(entries, { universe = [], activeSymbols = [], fingerprintOf = null } = {}) {
  const inUniverse = new Set(universe);
  const fresh = new Set(activeSymbols);
  const kept = [];
  const paused = [];
  const dropped = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!inUniverse.has(entry.symbol)) dropped.push({ entry, reason: 'symbol_retired' });
    else if (entry.fingerprint !== undefined && typeof fingerprintOf === 'function' && entry.fingerprint !== fingerprintOf(entry)) dropped.push({ entry, reason: 'rules_changed' });
    else if (!fresh.has(entry.symbol)) paused.push(entry);
    else kept.push(entry);
  }
  return { kept, paused, dropped };
}
