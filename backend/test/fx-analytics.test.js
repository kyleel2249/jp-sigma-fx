import test from 'node:test';
import assert from 'node:assert/strict';
import { analysePatterns, acf, benjaminiHochberg, binomialTest, logReturns, normalCdf, normalInv, serialDependence, volatilityRegimes } from '../functions/_lib/fx-analytics.js';
import { bandForecast, directionVerdict, fitLogistic, runForecasts, volatilityForecastTest, walkForwardDirection } from '../functions/_lib/fx-forecast.js';
import { synth, gaussian } from './helpers-fx.js';

// SYNTHETIC data with known structure (seeded). These tests check that the methods find structure that is there
// and stay quiet when it is not. They say nothing about real GBPUSD behaviour.
const closesOf = (rows) => rows.map((r) => r.close);

test('normal helpers are accurate', () => {
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-3);
  assert.ok(Math.abs(normalInv(0.975) - 1.96) < 1e-3);
  assert.ok(Math.abs(normalInv(0.5)) < 1e-9);
});

test('Benjamini-Hochberg keeps strong results and drops a lone lucky p-value among many', () => {
  const ps = [0.0001, 0.0002, ...Array(40).fill(0.5), 0.04];
  const keep = benjaminiHochberg(ps, 0.05);
  assert.ok(keep.has(0) && keep.has(1)); assert.equal(keep.has(ps.length - 1), false);
});

test('binomial test: 5200/10000 is significant, 5030/10000 is not', () => {
  assert.ok(binomialTest(5200, 10000).p < 0.001); assert.ok(binomialTest(5030, 10000).p > 0.4);
});

test('a random walk shows no serial dependence, no surviving pattern and no directional edge', () => {
  const g = gaussian(11); const rows = synth(5000, () => 0.006 * g());
  const s = serialDependence(logReturns(closesOf(rows)));
  assert.ok(s.ljungBoxReturns.p > 0.01);
  const a = analysePatterns(rows);
  assert.equal(a.patterns.survivingFdr5, 0);
  const f = runForecasts(rows);
  assert.equal(f.direction.verdict, 'no_statistically_reliable_directional_edge');
});

test('planted AR(1) structure is detected by the ACF and by the walk-forward direction model', () => {
  const g = gaussian(7); const rows = synth(6000, (prev) => 0.12 * prev + 0.005 * g());
  assert.ok(Math.abs(acf(logReturns(closesOf(rows)), 1) - 0.12) < 0.04);
  const d = walkForwardDirection(closesOf(rows), { horizon: 1 });
  assert.ok(d.accuracy > 0.52 && d.pValueVs50 < 0.01, `accuracy ${d.accuracy}`);
  assert.equal(runForecasts(rows).direction.verdict, 'candidate_edge_requires_forward_test');
});

test('GARCH volatility clustering is found, EWMA beats constant variance, and bands are calibrated', () => {
  const g = gaussian(3); let h = 2.5e-5; let e = 0;
  const rows = synth(6000, () => { h = 5e-7 + 0.08 * e * e + 0.9 * h; e = Math.sqrt(h) * g(); return e; });
  const r = logReturns(closesOf(rows));
  const s = serialDependence(r);
  assert.ok(s.absReturnsAcf[0] > 0.05 && s.ljungBoxAbsReturns.p < 0.001);
  const v = volatilityForecastTest(r);
  assert.ok(v.ranking.findIndex((m) => m.model === 'ewma94') < v.ranking.findIndex((m) => m.model === 'longRun'));
  const b = bandForecast(closesOf(rows));
  for (const c of b.coverage) assert.ok(Math.abs(c.observed - c.nominal) < 0.04, `${c.horizonDays}d ${c.nominal} observed ${c.observed}`);
  const regimes = volatilityRegimes(r);
  assert.ok(regimes.persistence.high.stayProbability > 0.6);
});

test('walk-forward never trains on the future: scrambling only the final year leaves earlier forecasts unchanged', () => {
  const g = gaussian(21); const rows = synth(4000, (prev) => 0.1 * prev + 0.005 * g());
  const closes = closesOf(rows); const cut = closes.length - 250;
  const altered = closes.slice(); for (let i = cut; i < altered.length; i++) altered[i] = closes[cut - 1] * (1 + 0.5 * Math.sin(i));
  const a = walkForwardDirection(closes.slice(0, cut), { horizon: 1 }); const b = walkForwardDirection(altered.slice(0, cut), { horizon: 1 });
  assert.deepEqual(a, b);
  assert.ok(walkForwardDirection(closes, { horizon: 1 }).testDays > a.testDays);
});

test('logistic fit recovers a known relationship', () => {
  const g = gaussian(2); const X = []; const y = [];
  for (let i = 0; i < 4000; i++) { const x1 = g(); const x2 = g(); X.push([x1, x2]); y.push(g() < 2 * x1 ? 1 : 0); }
  const w = fitLogistic(X, y); assert.ok(w[1] > 0.7 && Math.abs(w[2]) < 0.2);
});

test('verdict is conservative when cost or baselines are not beaten', () => {
  const good = { available: true, pValueVs50: 0.001, pValueVsMajority: 0.01, beatsBaseRateBrier: true, firstHalfAccuracy: 0.53, secondHalfAccuracy: 0.52, economics: { netMeanDailyBp: -0.4 } };
  assert.equal(directionVerdict(good, { available: false }).verdict, 'statistical_signal_not_tradable');
  assert.equal(directionVerdict({ ...good, economics: { netMeanDailyBp: 0.4 } }, { available: false }).verdict, 'candidate_edge_requires_forward_test');
  assert.equal(directionVerdict({ ...good, secondHalfAccuracy: 0.49 }, { available: false }).verdict, 'no_statistically_reliable_directional_edge');
});
