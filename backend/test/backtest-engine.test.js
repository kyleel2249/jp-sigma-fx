import test from 'node:test';
import assert from 'node:assert/strict';
import {
  M15, simulateTrades, stats, evaluateSplit, walkForwardFolds, bootstrapMean, mulberry32, dataQuality, coverageReport,
  assessRobustness, parseEnforce, evaluateStrategy, pooledEvaluation, CHECK_IDS,
} from '../functions/_lib/backtest-engine.js';

const T0 = Date.UTC(2026, 11, 7); // a Monday, 00:00 UTC
const bar = (i, o, h, l, c) => ({ t: T0 + i * M15, o, h, l, c, v: 1 });
const flat = (i) => bar(i, 100, 100.4, 99.6, 100);
const TINY = { minM15Index: 1, minH1Index: -1 };
const LENIENT = { minTotalTrades: 2, minOosTrades: 1, minOosProfitFactor: 1, minOosExpectancyR: 0, maxOosDrawdownR: 99 };

/** A strategy stub: signals once, on the bar whose index is given, with a fixed stop and target. */
const signalAt = (index, side = 'BUY', stop = 99, target = 102) => ({ candles15m }) => {
  if (candles15m.at(-1).t !== T0 + index * M15) return { decision: 'NO_TRADE' };
  return { decision: side, entry: 100, stopLoss: side === 'BUY' ? stop : 101, takeProfit: side === 'BUY' ? target : 98 };
};
const run = (m15, evaluator, options = {}) => simulateTrades({ symbol: 'X', m15, h1: [], evaluator, options: { ...TINY, ...options } });

test('a target hit books the reward multiple and costs are charged in R', () => {
  const m15 = [flat(0), flat(1), flat(2), bar(3, 100, 102.5, 99.8, 102), flat(4)];
  const [trade] = run(m15, signalAt(1));
  assert.equal(trade.exitReason, 'target');
  assert.equal(trade.gross, 2);
  assert.ok(Math.abs(trade.costR - 0.16) < 1e-9); // 2 sides x (0.06% + 0.02%) of 100, over a risk of 1
  assert.equal(trade.side, 'BUY');
});

test('a stop hit loses exactly one R, and a bar touching both stop and target counts as the stop', () => {
  const stopped = run([flat(0), flat(1), bar(2, 100, 100.3, 98.9, 99.2), flat(3)], signalAt(1));
  assert.equal(stopped[0].gross, -1);
  assert.equal(stopped[0].exitReason, 'stop');
  const both = run([flat(0), flat(1), bar(2, 100, 102.5, 98.9, 100), flat(3)], signalAt(1));
  assert.equal(both[0].gross, -1);
});

test('a short trade is the mirror image', () => {
  const [trade] = run([flat(0), flat(1), bar(2, 100, 100.2, 97.9, 98), flat(3)], signalAt(1, 'SELL'));
  assert.equal(trade.exitReason, 'target');
  assert.equal(trade.gross, 2);
  assert.equal(trade.side, 'SELL');
});

test('a trade that reaches the hold limit is closed at the close; one still open when data ends is not counted', () => {
  const m15 = [flat(0), flat(1), flat(2), flat(3), flat(4), flat(5)];
  const [timeout] = run(m15, signalAt(1), { maxHoldBars: 3 });
  assert.equal(timeout.exitReason, 'timeout');
  assert.equal(timeout.gross, 0);
  assert.equal(timeout.bars, 3);
  assert.deepEqual(run(m15, signalAt(1), { maxHoldBars: 50 }), []);
});

test('only one trade is open at a time', () => {
  const always = ({ candles15m }) => ({ decision: 'BUY', entry: 100, stopLoss: 99, takeProfit: 102 });
  const m15 = [flat(0), flat(1), flat(2), bar(3, 100, 102.5, 99.8, 102), flat(4), flat(5), bar(6, 100, 102.5, 99.8, 102), flat(7)];
  const trades = run(m15, always);
  assert.deepEqual(trades.map((t) => t.t), [T0 + 1 * M15, T0 + 4 * M15]);
});

test('next_open fills at the next open and skips a gap through the stop', () => {
  const filled = run([flat(0), flat(1), bar(2, 100.5, 100.8, 100.2, 100.6), bar(3, 100.6, 103, 100.4, 102.5), flat(4)], signalAt(1, 'BUY', 99, 102), { entryModel: 'next_open' });
  assert.equal(filled.length, 1);
  assert.ok(Math.abs(filled[0].gross - (102 - 100.5) / 1.5) < 1e-9);
  const gapped = run([flat(0), flat(1), bar(2, 98.5, 99, 98, 98.8), flat(3), flat(4)], signalAt(1), { entryModel: 'next_open' });
  assert.deepEqual(gapped, []);
});

test('stats: win rate, profit factor, expectancy and drawdown', () => {
  const s = stats([2, -1, 2, -1, -1].map((gross, i) => ({ t: i, gross, costR: 0 })));
  assert.equal(s.trades, 5);
  assert.equal(s.winRate, 0.4);
  assert.ok(Math.abs(s.profitFactor - 4 / 3) < 1e-9);
  assert.ok(Math.abs(s.expectancyR - 0.2) < 1e-9);
  assert.equal(s.maxDrawdownR, 2);
  assert.equal(stats([]).profitFactor, 0);
  assert.equal(stats([{ t: 0, gross: 1, costR: 0 }]).profitFactor, 99);
  assert.ok(stats([{ t: 0, gross: 1, costR: 0.5 }]).expectancyR === 0.5);
  assert.ok(stats([{ t: 0, gross: 1, costR: 0.5 }]).expectancyR === 0.5);
});

test('qualification uses only actual modeled costs, not a doubled-cost stress scenario', () => {
  const trades = [
    { t: 100, gross: 0.3, costR: 0.2 },
    { t: 900, gross: 0.3, costR: 0.2 },
  ];
  const verdict = evaluateSplit(trades, 0, 1000, {
    minTotalTrades: 1, minOosTrades: 1, minOosProfitFactor: 1,
    minOosExpectancyR: 0, maxOosDrawdownR: 10,
  });
  assert.ok(Math.abs(verdict.oos.expectancyR - 0.1) < 1e-9);
  assert.equal(verdict.passed, true);
  assert.equal(verdict.oosDoubleCosts, undefined);
  assert.ok(!verdict.reasons.includes('not_profitable_at_double_costs'));
});

test('evaluateSplit reports each failed gate with its reason code', () => {
  const trades = [2, -1, 2, -1, -1].map((gross, i) => ({ t: i * 100, gross, costR: 0 }));
  const gates = { minTotalTrades: 15, minOosTrades: 6, minOosProfitFactor: 1.3, minOosExpectancyR: 0.1, maxOosDrawdownR: 6 };
  const verdict = evaluateSplit(trades, 0, 500, gates);
  assert.equal(verdict.passed, false);
  assert.ok(verdict.reasons.includes('only_5_trades_need_15'));
  assert.ok(verdict.reasons.some((r) => r.startsWith('only_') && r.includes('out_of_sample_trades_need_6')));
  assert.equal(evaluateSplit([], 0, 500, LENIENT).score, -99);
});

test('walk-forward folds split the test period and an empty fold counts as not positive', () => {
  const trades = [{ t: 100, gross: 1 }, { t: 450, gross: 1 }, { t: 650, gross: -1 }, { t: 900, gross: 1 }].map((x) => ({ ...x, costR: 0 }));
  const wf = walkForwardFolds(trades, 0, 1000, { folds: 3, warmupShare: 0.4 });
  assert.deepEqual(wf.folds.map((f) => f.trades), [1, 1, 1]);
  assert.equal(wf.positiveFolds, 2);
  assert.ok(Math.abs(wf.positiveShare - 2 / 3) < 1e-9);
  const sparse = walkForwardFolds([{ t: 450, gross: 1, costR: 0 }], 0, 1000, { folds: 3, warmupShare: 0.4 });
  assert.equal(sparse.foldsWithTrades, 1);
  assert.ok(Math.abs(sparse.positiveShare - 1 / 3) < 1e-9);
});

test('bootstrap is reproducible, brackets the mean and handles tiny samples', () => {
  const edge = [1, 2, 1.5, 2, 1, 1.5, 2, 1];
  const a = bootstrapMean(edge, { seed: 7 }), b = bootstrapMean(edge, { seed: 7 });
  assert.deepEqual(a, b);
  assert.ok(a.lower > 0 && a.lower <= a.mean && a.mean <= a.upper);
  assert.equal(a.probPositive, 1);
  const noise = bootstrapMean([1, -1, 1, -1, 1, -1, 1, -1], { seed: 7 });
  assert.ok(noise.lower < 0 && noise.upper > 0);
  assert.equal(bootstrapMean([1]), null);
  assert.equal(bootstrapMean([]), null);
  assert.notEqual(mulberry32(1)(), mulberry32(2)());
});

test('data quality ignores the weekend closure but counts a mid-week gap and duplicates', () => {
  const H = 3_600_000;
  const at = (day, hour) => ({ t: Date.UTC(2026, 11, day, hour) });
  const weekend = dataQuality([at(4, 20), at(4, 21), at(6, 22), at(6, 23)], H); // Fri 20:00 to Sun 23:00
  assert.equal(weekend.missingBars, 0);
  assert.equal(weekend.weekendClosures, 1);
  const gappy = dataQuality([at(8, 10), at(8, 11), at(8, 15), at(8, 15), at(8, 16)], H); // Tuesday, 3 bars missing
  assert.equal(gappy.missingBars, 3);
  assert.equal(gappy.largestGapBars, 3);
  assert.equal(gappy.duplicates, 1);
  assert.ok(Math.abs(gappy.missingShare - 3 / 7) < 1e-9);
  assert.equal(dataQuality([], H).missingShare, 0);
});

test('coverage report: direction, sessions, spread over weeks and win concentration', () => {
  const day = 86_400_000;
  const trades = [
    { t: T0 + 8 * 3_600_000, side: 'BUY', gross: 2, costR: 0, bars: 4, exitReason: 'target' },
    { t: T0 + day + 14 * 3_600_000, side: 'SELL', gross: -1, costR: 0, bars: 2, exitReason: 'stop' },
    { t: T0 + 9 * day + 2 * 3_600_000, side: 'BUY', gross: 1, costR: 0, bars: 6, exitReason: 'target' },
  ];
  const c = coverageReport(trades, T0, T0 + 14 * day);
  assert.equal(c.longs, 2);
  assert.equal(c.shorts, 1);
  assert.deepEqual(c.bySession, { asia: 1, london: 1, newYork: 1, late: 0 });
  assert.equal(c.activeWeeks, 2);
  assert.equal(c.activeWeekShare, 1);
  assert.ok(Math.abs(c.topWinShare - 2 / 3) < 1e-9);
  assert.ok(Math.abs(c.maxGapDays - 7.5) < 1e-9);
  assert.deepEqual(c.exits, { target: 2, stop: 1 });
  assert.equal(coverageReport([], T0, T0 + 14 * day).topWinShare, 0);
});

test('robustness checks flag thin or concentrated results and skip data quality when it was not measured', () => {
  const t = [{ t: 100, gross: 1, costR: 0 }];
  const base = evaluateSplit(t, 0, 1000, LENIENT);
  const wf = walkForwardFolds(t, 0, 1000);
  const coverage = coverageReport(t, 0, 7 * 86_400_000);
  const r = assessRobustness({ base, walkForward: wf, confidence: null, coverage });
  assert.ok(!r.checks.some((c) => c.id === 'data_quality'));
  assert.ok(r.warnings.includes('trade_count'));
  assert.ok(r.warnings.includes('confidence'));
  const withQuality = assessRobustness({ base, walkForward: wf, confidence: null, coverage, quality: { missingShare: 0.2 } });
  assert.ok(withQuality.warnings.includes('data_quality'));
  assert.ok(CHECK_IDS.every((id) => typeof id === 'string'));
});

test('robustness only changes a verdict for the check ids that are enforced', () => {
  // Every winner sits in one walk-forward window, so the edge is not spread over the period.
  const trades = [{ t: 100, gross: 1 }, { t: 650, gross: 2 }, { t: 660, gross: 2 }, { t: 670, gross: 2 }].map((x) => ({ ...x, costR: 0.01 }));
  const common = { trades, startT: 0, endT: 1000, gates: LENIENT };
  const open = evaluateStrategy({ ...common });
  assert.equal(open.passed, true);
  assert.ok(open.robustness.warnings.includes('fold_consistency'));
  assert.equal(open.walkForward.positiveFolds, 1);
  const strict = evaluateStrategy({ ...common, options: { enforce: ['fold_consistency'] } });
  assert.equal(strict.passed, false);
  assert.ok(strict.reasons.includes('robustness_fold_consistency'));
  assert.equal(strict.score, open.score); // ranking order is never altered by the extra checks
  const unrelated = evaluateStrategy({ ...common, options: { enforce: ['data_quality'] } });
  assert.equal(unrelated.passed, true);
});

test('parseEnforce keeps known ids and reports typos', () => {
  assert.deepEqual(parseEnforce(' fold_consistency, confidence ,nope'), { enforce: ['fold_consistency', 'confidence'], unknown: ['nope'] });
  assert.deepEqual(parseEnforce(''), { enforce: [], unknown: [] });
  assert.deepEqual(parseEnforce(undefined), { enforce: [], unknown: [] });
});

test('pooling several symbols gives a larger sample than any one of them', () => {
  const mk = (offset) => ({ startT: 0, endT: 1000, trades: [100, 650, 700, 900].map((t) => ({ t: t + offset, gross: 1, costR: 0.01, side: 'BUY' })) });
  const pooled = pooledEvaluation([mk(0), mk(5), null], LENIENT);
  assert.equal(pooled.symbols, 2);
  assert.equal(pooled.all.trades, 8);
  assert.equal(pooledEvaluation([], LENIENT), null);
});

test('end to end on seeded synthetic candles: deterministic and well formed', () => {
  const rand = mulberry32(99);
  let p = 100;
  const m15 = Array.from({ length: 2500 }, (_, i) => {
    const o = p; p += (rand() - 0.5) * 0.6; return bar(i, o, Math.max(o, p) + rand() * 0.2, Math.min(o, p) - rand() * 0.2, p);
  });
  const h1 = [];
  for (let i = 0; i + 3 < m15.length; i += 4) { const g = m15.slice(i, i + 4); h1.push({ t: g[0].t, o: g[0].o, h: Math.max(...g.map((x) => x.h)), l: Math.min(...g.map((x) => x.l)), c: g[3].c, v: 1 }); }
  const evaluator = ({ candles15m }) => {
    const c = candles15m.at(-1);
    const k = Math.round((c.t - T0) / M15);
    if (k % 29 !== 0) return { decision: 'NO_TRADE' };
    return k % 2 ? { decision: 'BUY', entry: c.c, stopLoss: c.c - 0.8, takeProfit: c.c + 1.6 } : { decision: 'SELL', entry: c.c, stopLoss: c.c + 0.8, takeProfit: c.c - 1.6 };
  };
  const once = () => simulateTrades({ symbol: 'X', m15, h1, evaluator });
  const trades = once();
  assert.ok(trades.length > 20);
  assert.deepEqual(trades, once());
  const gates = { minTotalTrades: 15, minOosTrades: 6, minOosProfitFactor: 1.3, minOosExpectancyR: 0.1, maxOosDrawdownR: 6 };
  const ev = evaluateStrategy({ trades, startT: m15[0].t, endT: m15.at(-1).t, gates, options: { quality: dataQuality(m15, M15) } });
  assert.equal(ev.quality.missingBars, 0);
  assert.equal(ev.walkForward.folds.length, 4);
  assert.ok(ev.confidence && ev.confidence.lower <= ev.confidence.upper);
  assert.ok(ev.coverage.longs + ev.coverage.shorts === trades.length);
  assert.equal(ev.passed, evaluateSplit(trades, m15[0].t, m15.at(-1).t, gates).passed);
});
