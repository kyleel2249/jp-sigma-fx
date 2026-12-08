// Predictive analysis on daily closes, evaluated strictly walk-forward: a model is only ever scored on days that come after
// the data it was fitted on, features use information available at that day's close, and standardisation uses training data only.
//
// Two forecasts are produced:
//   1. Volatility and a price band (what a risk model can honestly say): EWMA / rolling / long-run variance models are scored
//      against realised moves (QLIKE), and the 80% and 95% bands are checked for calibration (did the real move land inside?).
//   2. Direction of the next day and the next 5 days (a logistic model over momentum, volatility-ratio and mean-reversion
//      features) against the naive baselines. The verdict is deliberately conservative: an edge must beat the 50% / majority
//      baselines with a small p-value, survive a per-trade cost, and hold in both halves of the test period.
import { acf, binomialTest, ewmaVariance, logReturns, mean, normalInv, rollingStd, std, TRADING_DAYS } from './fx-analytics.js';

const round = (x, d = 5) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);

/** Causal features at each close index t (needs t >= 250). Row t describes information known at the close of day t. */
export function buildFeatures(closes) {
  const r = logReturns(closes);                                  // r[t-1] = return of day t
  const ew = ewmaVariance(r, 0.94, 20);                          // ew[t-1] = variance after day t
  const rows = [];
  const cumSq = new Array(closes.length).fill(0);                // cumSq[t] = sum of squared returns up to day t
  for (let t = 1; t < closes.length; t++) cumSq[t] = cumSq[t - 1] + r[t - 1] ** 2;
  for (let t = 250; t < closes.length - 1; t++) {
    const ret = (k) => Math.log(closes[t] / closes[t - k]);
    let lm = 0; for (let k = t - 49; k <= t; k++) lm += closes[k]; lm /= 50;
    let lv = 0; for (let k = t - 49; k <= t; k++) lv += (closes[k] - lm) ** 2;
    const sd50 = Math.sqrt(lv / 49);
    const longVol = Math.sqrt(cumSq[t] / t);                     // expanding long-run vol: no look-ahead
    const vol = Math.sqrt(ew[t - 1]);
    rows.push({
      t,
      x: [ret(1) / vol, ret(5) / (vol * Math.sqrt(5)), ret(20) / (vol * Math.sqrt(20)), ret(60) / (vol * Math.sqrt(60)),
        sd50 > 0 ? (closes[t] - lm) / sd50 : 0, Math.log(vol / longVol)],
      y1: closes[t + 1] > closes[t] ? 1 : 0,
      y5: t + 5 < closes.length ? (closes[t + 5] > closes[t] ? 1 : 0) : null,
      fwd1: Math.log(closes[t + 1] / closes[t]),
    });
  }
  return rows;
}
export const FEATURE_NAMES = ['ret1/vol', 'ret5/vol', 'ret20/vol', 'ret60/vol', 'zScore50', 'volRatio'];

/** Ridge-penalised logistic regression by Newton/IRLS. X rows are standardised; an intercept is added. */
export function fitLogistic(X, y, { ridge = 5, iterations = 8 } = {}) {
  const n = X.length; const p = X[0].length + 1; let w = new Array(p).fill(0);
  for (let it = 0; it < iterations; it++) {
    const H = Array.from({ length: p }, () => new Array(p).fill(0)); const g = new Array(p).fill(0);
    for (let i = 0; i < n; i++) {
      let z = w[0]; for (let j = 1; j < p; j++) z += w[j] * X[i][j - 1];
      const pr = 1 / (1 + Math.exp(-z)); const s = pr * (1 - pr) + 1e-9; const e = y[i] - pr;
      g[0] += e; H[0][0] += s;
      for (let j = 1; j < p; j++) { g[j] += e * X[i][j - 1]; H[0][j] += s * X[i][j - 1]; H[j][0] = H[0][j]; for (let k = 1; k <= j; k++) { const v = s * X[i][j - 1] * X[i][k - 1]; H[j][k] += v; if (k !== j) H[k][j] += v; } }
    }
    for (let j = 1; j < p; j++) { g[j] -= ridge * w[j]; H[j][j] += ridge; }
    const step = solve(H, g); if (!step) break;
    let move = 0; for (let j = 0; j < p; j++) { w[j] += step[j]; move += Math.abs(step[j]); }
    if (move < 1e-6) break;
  }
  return w;
}
function solve(A, b) {   // Gaussian elimination with partial pivoting
  const n = b.length; const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}
const predict = (w, x) => { let z = w[0]; for (let j = 0; j < x.length; j++) z += w[j + 1] * x[j]; return 1 / (1 + Math.exp(-z)); };

/** Walk-forward direction test. Expanding training window, refit every `refitEvery` days, scored out-of-sample only. */
export function walkForwardDirection(closes, { minTrain = 1500, refitEvery = 63, horizon = 1, costBpPerSide = 2 } = {}) {
  const rows = buildFeatures(closes).filter((row) => (horizon === 5 ? row.y5 !== null : true));
  const key = horizon === 5 ? 'y5' : 'y1';
  if (rows.length < minTrain + 500) return { available: false, reason: 'insufficient_history', rows: rows.length };
  const out = [];
  let w = null; let mu = null; let sd = null; let fitAt = -Infinity;
  for (let i = minTrain; i < rows.length; i++) {
    // The label of a training row t is only known after t+horizon, so train on rows whose outcome is already in the past.
    if (i - fitAt >= refitEvery) {
      const train = rows.slice(0, i - horizon + 1);
      const p = train[0].x.length; mu = new Array(p).fill(0); sd = new Array(p).fill(1);
      for (let j = 0; j < p; j++) { const col = train.map((r) => r.x[j]); mu[j] = mean(col); sd[j] = std(col, mu[j]) || 1; }
      w = fitLogistic(train.map((r) => r.x.map((v, j) => (v - mu[j]) / sd[j])), train.map((r) => r[key]));
      fitAt = i;
    }
    const prob = predict(w, rows[i].x.map((v, j) => (v - mu[j]) / sd[j]));
    out.push({ date: i, prob, y: rows[i][key], fwd1: rows[i].fwd1, ret1: rows[i].x[0] });
  }
  // Non-overlapping scoring for the 5-day horizon so observations are independent.
  const scored = horizon === 5 ? out.filter((_, i) => i % 5 === 0) : out;
  const n = scored.length;
  const hits = scored.filter((o) => (o.prob >= 0.5) === (o.y === 1)).length;
  const ups = scored.filter((o) => o.y === 1).length;
  const majorityRate = Math.max(ups, n - ups) / n;
  const brier = mean(scored.map((o) => (o.prob - o.y) ** 2)); const baseRate = ups / n;
  const brierBase = mean(scored.map((o) => (baseRate - o.y) ** 2));
  const test = binomialTest(hits, n, 0.5);
  const vsMajority = binomialTest(hits, n, majorityRate);
  // Economic check at horizon 1 only: hold the sign of the forecast each day, pay `costBpPerSide` on every position change.
  let economics = null;
  if (horizon === 1) {
    const cost = costBpPerSide / 1e4; let prev = 0; const net = []; const gross = [];
    for (const o of scored) { const pos = o.prob >= 0.5 ? 1 : -1; const g = pos * o.fwd1; const c = prev !== 0 && pos !== prev ? 2 * cost : (prev === 0 ? cost : 0); gross.push(g); net.push(g - c); prev = pos; }
    const sh = (x) => { const s = std(x); return s > 0 ? (mean(x) / s) * Math.sqrt(TRADING_DAYS) : NaN; };
    economics = { costBpPerSide, grossMeanDailyBp: round(mean(gross) * 1e4, 3), netMeanDailyBp: round(mean(net) * 1e4, 3), grossSharpe: round(sh(gross), 3), netSharpe: round(sh(net), 3), assumption: 'cost per side is an assumption, not a quoted spread' };
  }
  const half = Math.floor(n / 2);
  const halfRate = (a) => a.filter((o) => (o.prob >= 0.5) === (o.y === 1)).length / (a.length || 1);
  return {
    available: true, horizonDays: horizon, testDays: n, refitEvery, minTrain,
    accuracy: round(hits / n, 4), pValueVs50: round(test.p, 6), majorityBaselineAccuracy: round(majorityRate, 4), pValueVsMajority: round(vsMajority.p, 6),
    brier: round(brier, 5), brierBaseRate: round(brierBase, 5), beatsBaseRateBrier: brier < brierBase,
    firstHalfAccuracy: round(halfRate(scored.slice(0, half)), 4), secondHalfAccuracy: round(halfRate(scored.slice(half)), 4), economics,
  };
}

/** Variance forecast comparison, scored on next-day squared return with QLIKE (lower is better). */
export function volatilityForecastTest(returns, { minTrain = 500 } = {}) {
  const ew = ewmaVariance(returns, 0.94, 20); const ew97 = ewmaVariance(returns, 0.97, 20); const rs = rollingStd(returns, 21);
  const losses = { ewma94: [], ewma97: [], rolling21: [], longRun: [] };
  let cum = 0; let cnt = 0;
  for (let i = 0; i < returns.length - 1; i++) {
    cum += returns[i] ** 2; cnt++;
    if (i < minTrain) continue;
    const real = returns[i + 1] ** 2 + 1e-12;
    const q = (f) => (f > 0 ? Math.log(f) + real / f : NaN);
    losses.ewma94.push(q(ew[i])); losses.ewma97.push(q(ew97[i])); losses.rolling21.push(q(rs[i] ** 2)); losses.longRun.push(q(cum / cnt));
  }
  const table = Object.entries(losses).map(([model, l]) => ({ model, qlike: round(mean(l.filter(Number.isFinite)), 4) })).sort((a, b) => a.qlike - b.qlike);
  return { scoredDays: losses.ewma94.length, ranking: table, best: table[0].model, absReturnAcfLag1: round(acf(returns.map(Math.abs), 1), 4) };
}

/** Price band for the next h days from the EWMA volatility at the last close, plus a walk-forward coverage check. */
export function bandForecast(closes, { horizons = [1, 5], levels = [0.8, 0.95], lambda = 0.94 } = {}) {
  const r = logReturns(closes); const ew = ewmaVariance(r, lambda, 20); const last = closes[closes.length - 1];
  const sigma = Math.sqrt(ew[ew.length - 1]);
  const bands = horizons.flatMap((h) => levels.map((lv) => {
    const z = normalInv(0.5 + lv / 2); const half = z * sigma * Math.sqrt(h);
    return { horizonDays: h, level: lv, low: round(last * Math.exp(-half), 5), high: round(last * Math.exp(half), 5), halfWidthPct: round((Math.exp(half) - 1) * 100, 3) };
  }));
  const coverage = [];
  for (const h of horizons) for (const lv of levels) {
    const z = normalInv(0.5 + lv / 2); let inside = 0; let total = 0;
    for (let i = 500; i + h < closes.length; i += h) {
      const move = Math.abs(Math.log(closes[i + h] / closes[i])); if (move <= z * Math.sqrt(ew[i - 1]) * Math.sqrt(h)) inside++; total++;
    }
    coverage.push({ horizonDays: h, nominal: lv, observed: round(inside / total, 4), windows: total });
  }
  return { asOfClose: last, sigmaDaily: round(sigma, 6), sigmaAnnualised: round(sigma * Math.sqrt(TRADING_DAYS), 4), bands, coverage, method: `EWMA lambda ${lambda}, normal quantiles, centred on the last close (no drift)` };
}

/** Conservative verdict on the direction models. */
export function directionVerdict(d1, d5) {
  const passes = (d) => d?.available && d.pValueVs50 < 0.01 && d.pValueVsMajority < 0.05 && d.beatsBaseRateBrier && d.firstHalfAccuracy > 0.5 && d.secondHalfAccuracy > 0.5;
  const net = d1?.economics?.netMeanDailyBp;
  if (passes(d1) && Number(net) > 0) return { verdict: 'candidate_edge_requires_forward_test', detail: '1-day direction beat every baseline out of sample, in both halves and net of the assumed cost. Treat as a hypothesis for a forward Demo test only.' };
  if (passes(d1) || passes(d5)) return { verdict: 'statistical_signal_not_tradable', detail: 'A direction model beat the baselines but did not survive the cost or horizon checks, so it is not a trading edge.' };
  return { verdict: 'no_statistically_reliable_directional_edge', detail: 'Out-of-sample direction accuracy is not distinguishable from the baselines under walk-forward testing. Prefer the volatility and band forecasts, which are measurable.' };
}

export function runForecasts(rows, opts = {}) {
  const closes = rows.map((r) => r.close); const r = logReturns(closes);
  const direction1d = walkForwardDirection(closes, { horizon: 1, ...opts });
  const direction5d = walkForwardDirection(closes, { horizon: 5, ...opts });
  return {
    volatility: volatilityForecastTest(r), bands: bandForecast(closes),
    direction: { features: FEATURE_NAMES, oneDay: direction1d, fiveDay: direction5d, ...directionVerdict(direction1d, direction5d) },
  };
}
