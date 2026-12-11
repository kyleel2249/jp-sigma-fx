// Pure helpers for the EURUSDUSDT / GBPUSDUSDT rework study (backend/scripts/fx-rework.mjs).
// No network, no files, no clock, no orders. Settings are chosen on an earlier period only and judged once on a later,
// untouched period, so the trial count cannot flatter the result.
import { stats, bootstrapMean } from './backtest-engine.js';
import { RETEST_DEFAULTS } from './fx-break-retest.js';

export const REWORK_AXES = Object.freeze({
  minImpulseAtr: [2.0, 1.5, 1.2],
  maxZoneAtr: [3.0, 4.0],
  minBreakoutBodyRatio: [0.5, 0.4],
  retestToleranceAtr: [0.25, 0.4],
  minRewardRisk: [2.0, 3.0],
});

/** Every combination of the axes; the first entry is always the unchanged live defaults. */
export function buildReworkGrid(axes = REWORK_AXES) {
  const keys = Object.keys(axes);
  let combos = [{}];
  for (const k of keys) combos = combos.flatMap((c) => axes[k].map((v) => ({ ...c, [k]: v })));
  const baseKey = JSON.stringify(Object.fromEntries(keys.map((k) => [k, RETEST_DEFAULTS[k]])));
  const list = combos.map((c) => ({ id: keys.map((k) => `${k}=${c[k]}`).join(','), config: c, base: JSON.stringify(c) === baseKey }));
  return [...list.filter((x) => x.base), ...list.filter((x) => !x.base)];
}

const net = (trades, mult = 1) => trades.map((t) => t.gross - mult * t.costR);

/**
 * Picks one setting from in-sample trades only. A setting must have enough pooled trades and stay profitable at double
 * costs in-sample; the best by (double-cost expectancy x sqrt(trades)) wins. Null means nothing earned the right to be tested.
 * @param {Array<{id:string, config:object, trades:Array}>} rows pooled in-sample trades per setting
 */
export function selectInSample(rows, { minTrades = 20 } = {}) {
  const scored = rows
    .map((r) => ({ ...r, s1: stats(r.trades), s2: stats(r.trades, 2) }))
    .filter((r) => r.s2.trades >= minTrades && r.s2.expectancyR > 0 && r.s1.profitFactor > 1);
  scored.sort((a, b) => b.s2.expectancyR * Math.sqrt(b.s2.trades) - a.s2.expectancyR * Math.sqrt(a.s2.trades));
  return scored[0] || null;
}

export const HOLDOUT_GATES = Object.freeze({ minTrades: 15, minProfitFactor: 1.2, confidence: 0.8 });

/** Verdict on the untouched period. It can only ever say "needs a forward test", never "deploy". */
export function holdoutVerdict(trades, gates = {}) {
  const g = { ...HOLDOUT_GATES, ...gates };
  const s1 = stats(trades), s2 = stats(trades, 2);
  const interval = bootstrapMean(net(trades), { confidence: g.confidence });
  const reasons = [];
  let verdict;
  if (!trades.length) { reasons.push('no_trades'); verdict = 'NO_TRADES'; }
  else if (trades.length < g.minTrades) { reasons.push(`only_${trades.length}_trades_need_${g.minTrades}`); verdict = 'INSUFFICIENT_SAMPLE'; }
  else {
    if (s1.expectancyR <= 0) reasons.push('expectancy_not_positive');
    if (s1.profitFactor < g.minProfitFactor) reasons.push('profit_factor_too_low');
    if (s2.expectancyR <= 0) reasons.push('not_profitable_at_double_costs');
    if (!interval || interval.lower <= 0) reasons.push('interval_includes_zero');
    verdict = reasons.length ? 'FAILS_HOLDOUT' : 'PASSES_HOLDOUT_REQUIRES_FORWARD_TEST';
  }
  return { verdict, reasons, trades: trades.length, s1, s2, interval };
}

/** Time cut that gives the first `share` of the period to selection and the rest to the untouched test. */
export const splitTime = (startT, endT, share = 0.6) => startT + (endT - startT) * share;
