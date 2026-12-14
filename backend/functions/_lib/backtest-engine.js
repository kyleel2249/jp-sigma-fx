// Pure backtest and validation engine for the weekend research job (backend/scripts/weekend-research.mjs).
// No network, no files, no clock: everything here is deterministic, so it is unit-tested. It places no orders.
//
// Two layers:
//  1. simulateTrades / stats / evaluateSplit reproduce the original weekend-research behaviour exactly, so the gates that
//     decide what may trade live do not change unless an operator opts in.
//  2. Sample-coverage and robustness measures (walk-forward folds, a bootstrap confidence interval, data-quality and
//     coverage reports, pooled results) are always computed and reported. They only affect a verdict for the check ids
//     listed in `enforce` (RESEARCH_ENFORCE_CHECKS in the job).
import { evaluateFxBreakRetest } from './fx-break-retest.js';
import { classifyStrategyEvidence } from './strategy-evidence.js';

export const M15 = 900_000;
export const H1 = 3_600_000;
const DAY = 86_400_000;

export const SIM_DEFAULTS = Object.freeze({
  feePctPerSide: 0.06,
  slippagePctPerSide: 0.02,
  maxHoldBars: 96,
  inSampleShare: 0.6,
  minM15Index: 60,
  minH1Index: 205,
  /** 'signal': filled at the signal's entry price (original behaviour). 'next_open': filled at the next bar's open. */
  entryModel: 'signal',
});

export const ROBUSTNESS_THRESHOLDS = Object.freeze({
  maxMissingShare: 0.02,
  recommendedTrades: 30,
  minPositiveFoldShare: 0.5,
  minActiveWeekShare: 0.4,
  maxTopWinShare: 0.5,
});

export const CHECK_IDS = Object.freeze(['data_quality', 'trade_count', 'fold_consistency', 'confidence', 'coverage_spread', 'concentration']);

/**
 * Replays a strategy bar by bar over completed candles. A bar that touches both stop and target counts as the stop
 * (conservative). A trade still open when the data ends is not counted. One trade at a time.
 * @param {{symbol:string, m15:Array, h1:Array, config?:object, evaluator?:Function, options?:object}} input
 */
export function simulateTrades({ symbol, m15, h1, config = {}, evaluator = evaluateFxBreakRetest, options = {} }) {
  const o = { ...SIM_DEFAULTS, ...options };
  const trades = [];
  let hp = -1;
  let busyUntil = -1;
  for (let i = o.minM15Index; i < m15.length - 1; i++) {
    const closeT = m15[i].t + M15;
    while (hp + 1 < h1.length && h1[hp + 1].t + H1 <= closeT) hp++;
    if (hp < o.minH1Index || i <= busyUntil) continue;
    const signal = evaluator({
      symbol, config,
      candles15m: m15.slice(Math.max(0, i - 259), i + 1),
      candles1h: h1.slice(Math.max(0, hp - 399), hp + 1),
    });
    if (signal.decision !== 'BUY' && signal.decision !== 'SELL') continue;
    const dir = signal.decision === 'BUY' ? 1 : -1;
    const { stopLoss, takeProfit } = signal;
    let entry = signal.entry;
    if (o.entryModel === 'next_open') {
      entry = m15[i + 1].o;
      // The market opened through the stop, or already beyond the target: there is no trade to take.
      if (!((entry - stopLoss) * dir > 0) || !((takeProfit - entry) * dir > 0)) continue;
    }
    const risk = (entry - stopLoss) * dir;
    if (!(risk > 0)) continue;
    let exitIdx = -1, gross = 0, exitReason = '';
    const last = Math.min(i + o.maxHoldBars, m15.length - 1);
    for (let j = i + 1; j <= last; j++) {
      const bar = m15[j];
      const hitStop = dir > 0 ? bar.l <= stopLoss : bar.h >= stopLoss;
      const hitTarget = dir > 0 ? bar.h >= takeProfit : bar.l <= takeProfit;
      if (hitStop) { exitIdx = j; gross = -1; exitReason = 'stop'; break; }
      if (hitTarget) { exitIdx = j; gross = (takeProfit - entry) * dir / risk; exitReason = 'target'; break; }
      if (j === last && last === i + o.maxHoldBars) { exitIdx = j; gross = (bar.c - entry) * dir / risk; exitReason = 'timeout'; }
    }
    if (exitIdx < 0) continue;
    const costR = (2 * (o.feePctPerSide + o.slippagePctPerSide) / 100 * entry) / risk;
    trades.push({ t: m15[i].t, side: signal.decision, gross, costR, bars: exitIdx - i, exitReason });
    busyUntil = exitIdx;
  }
  return trades;
}

/** R-multiple statistics. costMultiple 2 doubles fees and slippage. */
export function stats(trades, costMultiple = 1) {
  const rs = trades.map((t) => t.gross - costMultiple * t.costR);
  const n = rs.length;
  const gains = rs.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const losses = -rs.filter((r) => r < 0).reduce((a, b) => a + b, 0);
  let cum = 0, peak = 0, drawdown = 0;
  for (const r of rs) { cum += r; peak = Math.max(peak, cum); drawdown = Math.max(drawdown, peak - cum); }
  return {
    trades: n,
    winRate: n ? rs.filter((r) => r > 0).length / n : 0,
    profitFactor: losses > 0 ? gains / losses : gains > 0 ? 99 : 0,
    expectancyR: n ? rs.reduce((a, b) => a + b, 0) / n : 0,
    maxDrawdownR: drawdown,
  };
}

/** The original verdict: one in-sample / out-of-sample split and the fixed gates. */
export function evaluateSplit(trades, startT, endT, gates, inSampleShare = SIM_DEFAULTS.inSampleShare) {
  const splitT = startT + (endT - startT) * inSampleShare;
  const inSample = trades.filter((t) => t.t < splitT);
  const oos = trades.filter((t) => t.t >= splitT);
  const all = stats(trades), is = stats(inSample), out = stats(oos), out2x = stats(oos, 2);
  const reasons = [];
  if (all.trades < gates.minTotalTrades) reasons.push(`only_${all.trades}_trades_need_${gates.minTotalTrades}`);
  if (out.trades < gates.minOosTrades) reasons.push(`only_${out.trades}_out_of_sample_trades_need_${gates.minOosTrades}`);
  if (out.trades && out.profitFactor < gates.minOosProfitFactor) reasons.push('out_of_sample_profit_factor_too_low');
  if (out.trades && out.expectancyR < gates.minOosExpectancyR) reasons.push('out_of_sample_expectancy_too_low');
  if (out.trades && out2x.expectancyR <= 0) reasons.push('not_profitable_at_double_costs');
  if (is.trades && is.expectancyR <= 0) reasons.push('in_sample_expectancy_not_positive');
  if (out.maxDrawdownR > gates.maxOosDrawdownR) reasons.push('out_of_sample_drawdown_too_deep');
  return {
    all, inSample: is, oos: out, oosDoubleCosts: out2x, passed: reasons.length === 0, reasons,
    score: out.trades ? out2x.expectancyR * Math.sqrt(out.trades) : -99,
  };
}

/**
 * Consecutive out-of-sample windows after an initial warm-up share of the period. The strategy has fixed rules, so
 * nothing is refitted: the point is to see whether the edge holds in every part of the period rather than in one split.
 * A window with no trades counts as not positive, so thin coverage is penalised instead of hidden.
 */
export function walkForwardFolds(trades, startT, endT, { folds = 4, warmupShare = 0.4, costMultiple = 1 } = {}) {
  const n = Math.max(1, Math.floor(folds));
  const testStart = startT + (endT - startT) * warmupShare;
  const width = (endT - testStart) / n;
  const list = [];
  for (let k = 0; k < n; k++) {
    const from = testStart + k * width;
    const to = k === n - 1 ? Infinity : from + width;
    const inFold = trades.filter((t) => t.t >= from && t.t < to);
    list.push({ index: k, from, to: k === n - 1 ? endT : to, ...stats(inFold, costMultiple) });
  }
  const withTrades = list.filter((f) => f.trades > 0);
  const positive = withTrades.filter((f) => f.expectancyR > 0);
  return {
    folds: list,
    foldsWithTrades: withTrades.length,
    positiveFolds: positive.length,
    positiveShare: list.length ? positive.length / list.length : 0,
  };
}

/** Small seeded generator so a bootstrap is reproducible. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bootstrap confidence interval for the mean of per-trade results. Null when there are fewer than two trades. */
export function bootstrapMean(values, { iterations = 2000, seed = 12345, confidence = 0.8 } = {}) {
  const n = values.length;
  if (n < 2) return null;
  const rand = mulberry32(seed);
  const means = new Float64Array(iterations);
  for (let it = 0; it < iterations; it++) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += values[Math.floor(rand() * n)];
    means[it] = sum / n;
  }
  means.sort();
  const alpha = (1 - confidence) / 2;
  let positive = 0;
  for (const m of means) if (m > 0) positive++;
  return {
    n, iterations, confidence,
    mean: values.reduce((a, b) => a + b, 0) / n,
    lower: means[Math.floor(alpha * iterations)],
    upper: means[Math.min(iterations - 1, Math.floor((1 - alpha) * iterations))],
    probPositive: positive / iterations,
  };
}

/** True when [fromT, toT) contains a whole UTC Saturday, i.e. the gap is the normal FX weekend closure. */
function spansWholeSaturday(fromT, toT) {
  let d = Math.ceil(fromT / DAY);
  while ((d + 4) % 7 !== 6) d++; // epoch day 0 was a Thursday; 6 is Saturday
  return (d + 1) * DAY <= toT;
}

/** Gaps, duplicates and ordering of a candle series. Weekend closures are not counted as missing data. */
export function dataQuality(bars, stepMs) {
  const sorted = [...bars].sort((a, b) => a.t - b.t);
  let duplicates = 0, missing = 0, largestGapBars = 0, weekendClosures = 0;
  const unique = [];
  for (const bar of sorted) {
    const prev = unique.at(-1);
    if (prev && bar.t === prev.t) { duplicates++; continue; }
    if (prev) {
      const gap = Math.round((bar.t - prev.t) / stepMs) - 1;
      if (gap > 0) {
        if (spansWholeSaturday(prev.t + stepMs, bar.t)) weekendClosures++;
        else { missing += gap; largestGapBars = Math.max(largestGapBars, gap); }
      }
    }
    unique.push(bar);
  }
  const total = unique.length + missing;
  return { bars: unique.length, duplicates, missingBars: missing, missingShare: total ? missing / total : 0, largestGapBars, weekendClosures };
}

const SESSIONS = [['asia', 0, 7], ['london', 7, 13], ['newYork', 13, 21], ['late', 21, 24]];

/** How the trades are spread across time, direction, session and exit type. Sessions are UTC approximations. */
export function coverageReport(trades, startT, endT) {
  const spanDays = Math.max(0, (endT - startT) / DAY);
  const weeks = Math.max(1, Math.ceil(spanDays / 7));
  const net = trades.map((t) => t.gross - t.costR);
  const gains = net.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const bySession = Object.fromEntries(SESSIONS.map(([name]) => [name, 0]));
  const exits = {};
  for (const t of trades) {
    const hour = new Date(t.t).getUTCHours();
    const s = SESSIONS.find(([, from, to]) => hour >= from && hour < to);
    if (s) bySession[s[0]]++;
    if (t.exitReason) exits[t.exitReason] = (exits[t.exitReason] || 0) + 1;
  }
  const times = trades.map((t) => t.t).sort((a, b) => a - b);
  let maxGapDays = spanDays;
  if (times.length >= 2) { maxGapDays = 0; for (let i = 1; i < times.length; i++) maxGapDays = Math.max(maxGapDays, (times[i] - times[i - 1]) / DAY); }
  const activeWeeks = new Set(trades.map((t) => Math.floor((t.t - startT) / (7 * DAY)))).size;
  const held = trades.filter((t) => Number.isFinite(t.bars));
  return {
    trades: trades.length,
    spanDays,
    tradesPer30d: spanDays ? trades.length / spanDays * 30 : 0,
    longs: trades.filter((t) => t.side === 'BUY').length,
    shorts: trades.filter((t) => t.side === 'SELL').length,
    activeWeeks, weeks, activeWeekShare: Math.min(1, activeWeeks / weeks),
    maxGapDays,
    topWinShare: gains > 0 ? Math.max(...net) / gains : 0,
    avgBarsHeld: held.length ? held.reduce((a, t) => a + t.bars, 0) / held.length : null,
    bySession, exits,
  };
}

/** Pass/fail checks on how much weight the result can bear. All are reported; only `enforce` ids change a verdict. */
export function assessRobustness({ base, walkForward, confidence, coverage, quality = null, thresholds = {} }) {
  const th = { ...ROBUSTNESS_THRESHOLDS, ...thresholds };
  const checks = [];
  if (quality) checks.push({ id: 'data_quality', pass: quality.missingShare <= th.maxMissingShare, value: quality.missingShare, threshold: th.maxMissingShare });
  checks.push(
    { id: 'trade_count', pass: base.all.trades >= th.recommendedTrades, value: base.all.trades, threshold: th.recommendedTrades },
    { id: 'fold_consistency', pass: walkForward.positiveShare >= th.minPositiveFoldShare, value: walkForward.positiveShare, threshold: th.minPositiveFoldShare },
    { id: 'confidence', pass: Boolean(confidence) && confidence.lower > 0, value: confidence ? confidence.lower : null, threshold: 0 },
    { id: 'coverage_spread', pass: coverage.activeWeekShare >= th.minActiveWeekShare, value: coverage.activeWeekShare, threshold: th.minActiveWeekShare },
    { id: 'concentration', pass: coverage.topWinShare <= th.maxTopWinShare, value: coverage.topWinShare, threshold: th.maxTopWinShare },
  );
  return { checks, warnings: checks.filter((c) => !c.pass).map((c) => c.id) };
}

/** Splits a comma list into known check ids and unknown ones (so a typo is reported rather than silently ignored). */
export function parseEnforce(text) {
  const ids = String(text || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { enforce: ids.filter((id) => CHECK_IDS.includes(id)), unknown: ids.filter((id) => !CHECK_IDS.includes(id)) };
}

/**
 * The original verdict plus walk-forward folds, a bootstrap interval on out-of-sample net results, coverage and
 * robustness checks. `enforce` lists the check ids that may bench a strategy; with none, `passed` equals evaluateSplit's.
 */
export function evaluateStrategy({ trades, startT, endT, gates, options = {} }) {
  const o = { inSampleShare: SIM_DEFAULTS.inSampleShare, folds: 4, warmupShare: 0.4, bootstrap: {}, thresholds: {}, enforce: [], quality: null, ...options };
  const base = evaluateSplit(trades, startT, endT, gates, o.inSampleShare);
  const splitT = startT + (endT - startT) * o.inSampleShare;
  const oosNet = trades.filter((t) => t.t >= splitT).map((t) => t.gross - t.costR);
  const walkForward = walkForwardFolds(trades, startT, endT, { folds: o.folds, warmupShare: o.warmupShare });
  const confidence = bootstrapMean(oosNet, o.bootstrap);
  const coverage = coverageReport(trades, startT, endT);
  const robustness = assessRobustness({ base, walkForward, confidence, coverage, quality: o.quality, thresholds: o.thresholds });
  const enforced = robustness.checks.filter((c) => !c.pass && o.enforce.includes(c.id)).map((c) => `robustness_${c.id}`);
  const reasons = [...base.reasons, ...enforced];
  const evidence = classifyStrategyEvidence({ reasons, base, walkForward, confidence, quality: o.quality });
  return { ...base, reasons, passed: reasons.length === 0, walkForward, confidence, coverage, robustness, quality: o.quality, evidence };
}

/** One evaluation over several symbols' trades together: a larger sample than any single symbol gives. */
export function pooledEvaluation(items, gates, options = {}) {
  const usable = items.filter((x) => x && Array.isArray(x.trades));
  if (!usable.length) return null;
  const trades = usable.flatMap((x) => x.trades).sort((a, b) => a.t - b.t);
  const startT = Math.min(...usable.map((x) => x.startT));
  const endT = Math.max(...usable.map((x) => x.endT));
  return { symbols: usable.length, ...evaluateStrategy({ trades, startT, endT, gates, options: { ...options, quality: null } }) };
}
