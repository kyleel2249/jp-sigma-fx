// Pattern analysis on a long daily close series. Pure, deterministic functions: no I/O, no clock, no randomness.
// Daily closes only (no OHLC), so candle patterns are out of scope; what is measured is return distribution, volatility
// clustering, serial dependence, calendar effects, momentum, breakout follow-through and mean reversion.
//
// Honesty rules built in: every study reports its sample size and p-value, overlapping observations are avoided
// (forward windows are non-overlapping), and the headline "significant" flag uses Benjamini-Hochberg FDR over ALL tests run,
// because scanning many patterns on one history will always turn up some that look good by chance.

export const TRADING_DAYS = 252;
const SQRT2 = Math.SQRT2;

export function erf(x) {   // Abramowitz-Stegun 7.1.26, |error| < 1.5e-7
  const s = Math.sign(x); const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
export const normalCdf = (z) => 0.5 * (1 + erf(z / SQRT2));
export const twoSidedP = (z) => (Number.isFinite(z) ? 2 * (1 - normalCdf(Math.abs(z))) : 1);
/** Inverse normal CDF (Acklam), accurate to ~1e-9 on (0,1). */
export function normalInv(p) {
  if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const lo = 0.02425;
  let q; let r;
  if (p < lo) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) { q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  q = p - 0.5; r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export const sum = (x) => { let s = 0; for (const v of x) s += v; return s; };
export const mean = (x) => (x.length ? sum(x) / x.length : NaN);
export function std(x, m = mean(x)) { if (x.length < 2) return NaN; let s = 0; for (const v of x) s += (v - m) ** 2; return Math.sqrt(s / (x.length - 1)); }
export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q; const lo = Math.floor(pos); const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
export const logReturns = (closes) => { const r = new Array(Math.max(closes.length - 1, 0)); for (let i = 1; i < closes.length; i++) r[i - 1] = Math.log(closes[i] / closes[i - 1]); return r; };
const round = (x, d = 6) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);

/** Mean test with a t statistic (normal tail, adequate for n >= 30). */
export function meanTest(x) {
  const n = x.length; const m = mean(x); const s = std(x, m);
  const t = n > 1 && s > 0 ? m / (s / Math.sqrt(n)) : NaN;
  return { n, mean: m, t, p: n >= 30 ? twoSidedP(t) : 1 };
}
/** Exact-ish two-sided binomial test against p0 using the normal approximation with continuity correction. */
export function binomialTest(successes, n, p0 = 0.5) {
  if (!n) return { n, rate: NaN, p: 1 };
  const z = (Math.abs(successes - n * p0) - 0.5) / Math.sqrt(n * p0 * (1 - p0));
  return { n, rate: successes / n, p: n >= 30 ? twoSidedP(Math.max(z, 0)) : 1 };
}
/** Benjamini-Hochberg: returns a Set of test indexes that survive at false-discovery rate q. */
export function benjaminiHochberg(pvalues, q = 0.05) {
  const order = pvalues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  let cut = -1;
  order.forEach((o, k) => { if (o.p <= ((k + 1) / order.length) * q) cut = k; });
  return new Set(order.slice(0, cut + 1).map((o) => o.i));
}

export function describeReturns(r) {
  const n = r.length; const m = mean(r); const s = std(r, m);
  let m3 = 0; let m4 = 0; for (const v of r) { const d = (v - m) / s; m3 += d ** 3; m4 += d ** 4; }
  const sorted = [...r].sort((a, b) => a - b);
  return {
    n, meanDaily: round(m, 8), stdDaily: round(s, 8), annualisedVol: round(s * Math.sqrt(TRADING_DAYS), 5),
    skew: round(m3 / n, 4), excessKurtosis: round(m4 / n - 3, 4),
    q01: round(quantile(sorted, 0.01), 6), q05: round(quantile(sorted, 0.05), 6), q95: round(quantile(sorted, 0.95), 6), q99: round(quantile(sorted, 0.99), 6),
    worstDay: round(sorted[0], 6), bestDay: round(sorted[n - 1], 6),
  };
}

export function acf(x, lag) {
  const n = x.length; if (lag >= n) return NaN;
  const m = mean(x); let num = 0; let den = 0;
  for (let i = 0; i < n; i++) den += (x[i] - m) ** 2;
  for (let i = lag; i < n; i++) num += (x[i] - m) * (x[i - lag] - m);
  return den > 0 ? num / den : NaN;
}
/** Serial dependence in returns and in |returns| (volatility clustering), with a Ljung-Box statistic over `lags`. */
export function serialDependence(r, lags = 10) {
  const n = r.length; const abs = r.map(Math.abs);
  const band = 1.96 / Math.sqrt(n);
  const row = (series) => Array.from({ length: lags }, (_, k) => round(acf(series, k + 1), 4));
  const lb = (series) => { let q = 0; for (let k = 1; k <= lags; k++) q += acf(series, k) ** 2 / (n - k); return n * (n + 2) * q; };
  // Chi-square(lags) upper tail via Wilson-Hilferty normal approximation.
  const chiP = (q) => 1 - normalCdf((((q / lags) ** (1 / 3)) - (1 - 2 / (9 * lags))) / Math.sqrt(2 / (9 * lags)));
  // Wald-Wolfowitz runs test on signs.
  const signs = r.filter((v) => v !== 0).map((v) => v > 0);
  const nPos = signs.filter(Boolean).length; const nNeg = signs.length - nPos;
  let runs = signs.length ? 1 : 0; for (let i = 1; i < signs.length; i++) if (signs[i] !== signs[i - 1]) runs++;
  const mu = (2 * nPos * nNeg) / (nPos + nNeg) + 1; const v = (2 * nPos * nNeg * (2 * nPos * nNeg - nPos - nNeg)) / (((nPos + nNeg) ** 2) * (nPos + nNeg - 1));
  const z = v > 0 ? (runs - mu) / Math.sqrt(v) : NaN;
  return {
    n, confidenceBand95: round(band, 5), returnsAcf: row(r), absReturnsAcf: row(abs),
    ljungBoxReturns: { q: round(lb(r), 3), p: round(chiP(lb(r)), 6) },
    ljungBoxAbsReturns: { q: round(lb(abs), 3), p: round(chiP(lb(abs)), 6) },
    runsTest: { runs, expected: round(mu, 2), z: round(z, 3), p: round(twoSidedP(z), 6) },
  };
}

/** EWMA variance recursion (RiskMetrics lambda 0.94 by default); element i is the variance forecast for day i+1 made at close i. */
export function ewmaVariance(r, lambda = 0.94, seedN = 20) {
  const out = new Array(r.length); if (r.length < seedN) return out.fill(NaN);
  let v = mean(r.slice(0, seedN).map((x) => x * x));
  for (let i = 0; i < r.length; i++) { v = i < seedN ? v : lambda * v + (1 - lambda) * r[i] * r[i]; out[i] = v; }
  return out;
}
export function rollingStd(r, window = 21) {
  const out = new Array(r.length).fill(NaN);
  for (let i = window - 1; i < r.length; i++) { const w = r.slice(i - window + 1, i + 1); out[i] = std(w, mean(w)); }
  return out;
}

/** Volatility regimes from the 21-day realised vol: terciles of its own history, current regime, persistence and what follows each. */
export function volatilityRegimes(r, window = 21) {
  const rv = rollingStd(r, window); const valid = rv.filter(Number.isFinite);
  if (valid.length < 200) return { available: false, reason: 'insufficient_history' };
  const sorted = [...valid].sort((a, b) => a - b);
  const lo = quantile(sorted, 1 / 3); const hi = quantile(sorted, 2 / 3);
  const label = (v) => (v <= lo ? 'low' : v >= hi ? 'high' : 'mid');
  const stats = { low: { n: 0, nextAbs: [] }, mid: { n: 0, nextAbs: [] }, high: { n: 0, nextAbs: [] } };
  const trans = { low: { low: 0, mid: 0, high: 0 }, mid: { low: 0, mid: 0, high: 0 }, high: { low: 0, mid: 0, high: 0 } };
  for (let i = window - 1; i < r.length - 1; i++) {
    const a = label(rv[i]); const b = label(rv[i + 1]);
    stats[a].n++; stats[a].nextAbs.push(Math.abs(r[i + 1])); trans[a][b]++;
  }
  const regimes = Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, { n: v.n, meanNextAbsReturn: round(mean(v.nextAbs), 6) }]));
  const persistence = Object.fromEntries(Object.entries(trans).map(([k, row]) => { const t = row.low + row.mid + row.high; return [k, { stayProbability: round(t ? row[k] / t : NaN, 4) }]; }));
  const current = rv[rv.length - 1];
  return { available: true, windowDays: window, lowBelow: round(lo, 6), highAbove: round(hi, 6), current: { vol21d: round(current, 6), annualised: round(current * Math.sqrt(TRADING_DAYS), 4), regime: label(current) }, regimes, persistence };
}

/** Weekday and calendar-month effects on log returns. */
export function seasonality(dates, r) {
  const wd = Array.from({ length: 5 }, () => []); const mo = Array.from({ length: 12 }, () => []);
  for (let i = 0; i < r.length; i++) {
    const d = new Date(`${dates[i + 1]}T00:00:00Z`); const day = d.getUTCDay();
    if (day >= 1 && day <= 5) wd[day - 1].push(r[i]);
    mo[d.getUTCMonth()].push(r[i]);
  }
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']; const mnames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmt = (name, x) => { const t = meanTest(x); return { name, n: t.n, meanDailyBp: round(t.mean * 1e4, 3), t: round(t.t, 3), p: round(t.p, 6) }; };
  return { weekday: wd.map((x, i) => fmt(names[i], x)), month: mo.map((x, i) => fmt(mnames[i], x)) };
}

/**
 * Generic event study: for each event index, the forward h-day log return; events closer than h days to the previous
 * accepted event are skipped so forward windows never overlap. Compared against the unconditional forward-return mean.
 */
function eventStudy(name, events, closes, h, baseline) {
  const fwd = []; let last = -Infinity;
  for (const i of events) { if (i + h >= closes.length || i - last < h) continue; fwd.push(Math.log(closes[i + h] / closes[i])); last = i; }
  const t = meanTest(fwd.map((v) => v - baseline.mean));
  const up = fwd.filter((v) => v > 0).length;
  return { name, horizonDays: h, events: fwd.length, meanFwdBp: round(mean(fwd) * 1e4, 3), excessVsBaselineBp: round(t.mean * 1e4, 3), hitRateUp: round(fwd.length ? up / fwd.length : NaN, 4), t: round(t.t, 3), p: round(t.p, 6) };
}
function unconditional(closes, h) {
  const f = []; for (let i = 0; i + h < closes.length; i += h) f.push(Math.log(closes[i + h] / closes[i]));
  return { mean: mean(f), n: f.length };
}

/** Pattern scans on closes: momentum, Donchian breakouts, mean reversion (z-score to SMA) and streak reversals. */
export function patternStudies(closes, { horizons = [1, 5, 21] } = {}) {
  const studies = [];
  for (const h of horizons) {
    const base = unconditional(closes, h);
    for (const lb of [5, 20, 60, 120, 250]) {
      const up = []; const dn = [];
      for (let i = lb; i < closes.length; i++) (closes[i] > closes[i - lb] ? up : dn).push(i);
      studies.push({ family: 'momentum', ...eventStudy(`close above close ${lb}d ago`, up, closes, h, base) });
      studies.push({ family: 'momentum', ...eventStudy(`close below close ${lb}d ago`, dn, closes, h, base) });
    }
    for (const n of [20, 55, 100]) {
      const hi = []; const lo = [];
      for (let i = n; i < closes.length; i++) {
        let mx = -Infinity; let mn = Infinity; for (let k = i - n; k < i; k++) { if (closes[k] > mx) mx = closes[k]; if (closes[k] < mn) mn = closes[k]; }
        if (closes[i] > mx) hi.push(i); else if (closes[i] < mn) lo.push(i);
      }
      studies.push({ family: 'breakout', ...eventStudy(`close above ${n}d high`, hi, closes, h, base) });
      studies.push({ family: 'breakout', ...eventStudy(`close below ${n}d low`, lo, closes, h, base) });
    }
    for (const n of [20, 50]) {
      const hi = []; const lo = [];
      for (let i = n; i < closes.length; i++) {
        const w = closes.slice(i - n + 1, i + 1); const m = mean(w); const s = std(w, m);
        if (s > 0) { const z = (closes[i] - m) / s; if (z >= 2) hi.push(i); else if (z <= -2) lo.push(i); }
      }
      studies.push({ family: 'mean_reversion', ...eventStudy(`z >= +2 vs ${n}d mean`, hi, closes, h, base) });
      studies.push({ family: 'mean_reversion', ...eventStudy(`z <= -2 vs ${n}d mean`, lo, closes, h, base) });
    }
    const r = logReturns(closes);
    for (const k of [3, 4, 5]) {
      const upS = []; const dnS = [];
      for (let i = k; i < r.length; i++) {
        let allUp = true; let allDn = true;
        for (let j = i - k + 1; j <= i; j++) { if (!(r[j] > 0)) allUp = false; if (!(r[j] < 0)) allDn = false; }
        if (allUp) upS.push(i + 1); if (allDn) dnS.push(i + 1);
      }
      studies.push({ family: 'streak', ...eventStudy(`${k} up days in a row`, upS, closes, h, base) });
      studies.push({ family: 'streak', ...eventStudy(`${k} down days in a row`, dnS, closes, h, base) });
    }
  }
  const usable = studies.filter((s) => s.events >= 30);
  const keep = benjaminiHochberg(usable.map((s) => s.p), 0.05);
  usable.forEach((s, i) => { s.survivesFdr5 = keep.has(i); });
  return {
    testsRun: studies.length, testsWithEnoughEvents: usable.length, survivingFdr5: usable.filter((s) => s.survivesFdr5).length,
    note: 'Forward windows do not overlap. Survival is judged by Benjamini-Hochberg at 5% across every test in this list, so a single impressive row is not evidence on its own.',
    top: [...usable].sort((a, b) => a.p - b.p).slice(0, 12),
  };
}

/** Everything pattern-related in one call. `rows` is [{date, close}] sorted ascending. */
export function analysePatterns(rows) {
  const closes = rows.map((r) => r.close); const dates = rows.map((r) => r.date); const r = logReturns(closes);
  return {
    sample: { rows: rows.length, first: dates[0], last: dates[dates.length - 1], returns: r.length },
    distribution: describeReturns(r), serialDependence: serialDependence(r), volatility: volatilityRegimes(r),
    seasonality: seasonality(dates, r), patterns: patternStudies(closes),
  };
}
