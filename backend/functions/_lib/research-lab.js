// Pure helpers for the weekend research lab (backend/scripts/weekend-lab.mjs).
// No network, no files, no clock: everything here is deterministic and unit-tested. It places no orders and does not
// change any live setting. Results are research output only.
//
// Demo and Live are modelled as two fill profiles of the same strategy rules:
//  - demo: paper fills at the signal price with the base costs (how the app's Demo mode fills).
//  - live: the entry is the next bar's open and slippage is scaled up, a more cautious model of exchange fills.
import { mulberry32, stats } from './backtest-engine.js';

const DAY = 86_400_000;

export const PROFILES = Object.freeze({
  demo: Object.freeze({ id: 'demo', label: 'Demo (paper fills)', entryModel: 'signal', slippageMultiple: 1 }),
  live: Object.freeze({ id: 'live', label: 'Live (exchange fills)', entryModel: 'next_open', slippageMultiple: 1.5 }),
});

/** Factor to multiply a trade's costR by so that a profile's slippage multiple is reflected. */
export function costFactor(profile, { feePctPerSide, slippagePctPerSide }) {
  const base = feePctPerSide + slippagePctPerSide;
  if (!(base > 0)) return 1;
  return (feePctPerSide + slippagePctPerSide * profile.slippageMultiple) / base;
}

export function scaleCosts(trades, factor) {
  if (factor === 1) return trades;
  return trades.map((t) => ({ ...t, costR: t.costR * factor }));
}

/** Net result of each trade in R after costs. */
export function netResults(trades) {
  return trades.map((t) => t.gross - t.costR);
}

const pick = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))];

/**
 * Monte Carlo over the order of trades (bootstrap with replacement): how deep a drawdown and how bad a final result
 * the same trade distribution can produce. Null with fewer than 5 trades.
 */
export function monteCarloRisk(netR, { iterations = 2000, seed = 777, horizon = null, ruinR = 10 } = {}) {
  const n = netR.length;
  if (n < 5) return null;
  const length = Math.max(1, Math.floor(horizon || n));
  const rand = mulberry32(seed);
  const drawdowns = new Float64Array(iterations);
  const finals = new Float64Array(iterations);
  let ruined = 0;
  let losing = 0;
  for (let it = 0; it < iterations; it++) {
    let cum = 0, peak = 0, dd = 0;
    for (let k = 0; k < length; k++) {
      cum += netR[Math.floor(rand() * n)];
      if (cum > peak) peak = cum;
      if (peak - cum > dd) dd = peak - cum;
    }
    drawdowns[it] = dd;
    finals[it] = cum;
    if (dd >= ruinR) ruined++;
    if (cum < 0) losing++;
  }
  drawdowns.sort();
  finals.sort();
  return {
    iterations, horizon: length, ruinR,
    drawdownR: { p50: pick(drawdowns, 0.5), p90: pick(drawdowns, 0.9), p95: pick(drawdowns, 0.95), p99: pick(drawdowns, 0.99) },
    finalR: { p5: pick(finals, 0.05), p50: pick(finals, 0.5), p95: pick(finals, 0.95) },
    probLoss: losing / iterations,
    probDrawdownAtLeastRuinR: ruined / iterations,
  };
}

/**
 * Fractional Kelly risk per trade as a share of equity, from the win rate and the average win/loss in R. Capped.
 * Null when there are no wins or no losses to estimate from. A research figure, not an instruction.
 */
export function fractionalKelly(netR, { fraction = 0.25, cap = 0.02 } = {}) {
  const wins = netR.filter((r) => r > 0);
  const losses = netR.filter((r) => r < 0);
  if (!wins.length || !losses.length) return null;
  const p = wins.length / netR.length;
  const avgWin = wins.reduce((a, b) => a + b, 0) / wins.length;
  const avgLoss = -losses.reduce((a, b) => a + b, 0) / losses.length;
  const payoff = avgWin / avgLoss;
  const kelly = p - (1 - p) / payoff;
  return { winRate: p, payoff, kelly, suggestedRiskFraction: kelly > 0 ? Math.min(cap, kelly * fraction) : 0 };
}

/** Positive finite numbers from a comma list; anything else is dropped. */
export function parseNumberList(text) {
  return String(text ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
}

/** The live strategy with its defaults, plus every combination of the research values. Research only. */
export function buildGrid({ minRewardRisk = [], retestToleranceAtr = [] } = {}) {
  const out = [{ id: 'fx-break-retest', config: {}, params: {}, base: true }];
  const rrs = minRewardRisk.length ? minRewardRisk : [null];
  const tols = retestToleranceAtr.length ? retestToleranceAtr : [null];
  for (const rr of rrs) {
    for (const tol of tols) {
      if (rr === null && tol === null) continue;
      const config = {}, params = {}, parts = [];
      if (rr !== null) { config.minRewardRisk = rr; params.minRewardRisk = rr; parts.push(`rr${rr}`); }
      if (tol !== null) { config.retestToleranceAtr = tol; params.retestToleranceAtr = tol; parts.push(`tol${tol}`); }
      out.push({ id: `sweep-${parts.join('-')}`, config, params, base: false });
    }
  }
  return out;
}

function sameKeys(params, keys) {
  return Boolean(params) && Object.keys(params).length === keys.length && keys.every((k) => k in params);
}

/**
 * A good setting whose neighbours (one parameter changed) are also profitable is more believable than a lone spike.
 * stable is null when an entry has no neighbours.
 */
export function parameterStability(entries) {
  const out = new Map();
  for (const e of entries) {
    const keys = Object.keys(e.params || {});
    const neighbours = keys.length
      ? entries.filter((o) => o !== e && sameKeys(o.params, keys) && keys.filter((k) => o.params[k] !== e.params[k]).length === 1)
      : [];
    const mean = neighbours.length ? neighbours.reduce((a, o) => a + o.expectancyR, 0) / neighbours.length : null;
    out.set(e.id, { neighbours: neighbours.length, neighbourMeanExpectancyR: mean, stable: mean === null ? null : e.expectancyR > 0 && mean > 0 });
  }
  return out;
}

/** Bonferroni-style confidence level when several settings were tried: the more trials, the stricter the interval. */
export function adjustedConfidence(trials, confidence = 0.8) {
  return 1 - (1 - confidence) / Math.max(1, Math.floor(trials) || 1);
}

/**
 * Forward test: trades the frozen rules produced after the freeze time, compared with what the backtest expected.
 * insufficient < minTrades; failing = not profitable; degrading = profitable but under half the expected edge.
 */
export function forwardEvaluate({ trades, frozenAt, expected = null, minTrades = 5 }) {
  const forwardTrades = trades.filter((t) => t.t >= frozenAt);
  const forward = stats(forwardTrades);
  let verdict;
  if (forward.trades < minTrades) verdict = 'insufficient';
  else if (forward.expectancyR <= 0) verdict = 'failing';
  else {
    const threshold = Math.max(0, 0.5 * (expected?.expectancyR ?? 0));
    verdict = forward.expectancyR < threshold ? 'degrading' : 'holding';
  }
  return { forward, verdict, minTrades };
}

export function makeSnapshot({ now, entries }) {
  return { version: 1, frozenAt: now, frozenAtIso: new Date(now).toISOString(), entries };
}

/** A stored snapshot, or null when it is missing or malformed (so a bad cache never breaks the job). */
export function validateState(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return null;
  if (!Number.isFinite(raw.frozenAt) || !Array.isArray(raw.entries)) return null;
  const entries = raw.entries.filter((e) => e && typeof e.symbol === 'string' && typeof e.strategyId === 'string'
    && PROFILES[e.profile] && e.config && typeof e.config === 'object')
    // Snapshots written before the ledger existed start their sample at the snapshot time.
    .map((e) => ({ ...e, since: Number.isFinite(e.since) ? e.since : raw.frozenAt, trades: Array.isArray(e.trades) ? e.trades.filter((t) => t && Number.isFinite(t.t) && Number.isFinite(t.gross) && Number.isFinite(t.costR)) : [] }));
  return { version: 1, frozenAt: raw.frozenAt, frozenAtIso: new Date(raw.frozenAt).toISOString(), entries };
}

const ledgerKey = (e) => `${e.profile}|${e.symbol}|${e.strategyId}`;
export const LEDGER_MAX_TRADES = 500;
export const LEDGER_MAX_ENTRIES = 100;

/**
 * Adds newly simulated trades to an entry's forward ledger. Only trades opened after the entry's start count. A recorded
 * trade is never dropped when it leaves the history window, and a re-simulated trade overlapping a recorded one is ignored.
 */
export function mergeForwardTrades(recorded, simulated, since, barMs = 900_000) {
  const out = [...(recorded || [])];
  const overlaps = (t) => out.some((r) => t.t <= r.t + (r.bars || 0) * barMs && r.t <= t.t + (t.bars || 0) * barMs);
  for (const t of simulated) {
    if (t.t >= since && !overlaps(t)) out.push({ t: t.t, gross: t.gross, costR: t.costR, bars: t.bars });
  }
  return out.sort((a, b) => a.t - b.t).slice(-LEDGER_MAX_TRADES);
}

/**
 * Entries of a new snapshot. Unchanged rules (same fingerprint) keep their start time, expectation and trades, so the
 * forward sample grows week after week. Changed rules start again. Unchanged entries that were not reselected are kept
 * while they have trades.
 */
export function carryForward(previous, fresh, now) {
  const old = new Map((previous?.entries || []).map((e) => [ledgerKey(e), e]));
  const out = fresh.map((e) => {
    const prior = old.get(ledgerKey(e));
    old.delete(ledgerKey(e));
    return prior && prior.fingerprint === e.fingerprint
      ? { ...e, since: prior.since, expected: prior.expected, trades: prior.trades || [] }
      : { ...e, since: now, trades: [] };
  });
  const current = new Map(fresh.map((e) => [`${e.profile}|${e.symbol}`, e.rules]));
  for (const e of old.values()) {
    if (e.trades?.length && e.rules !== undefined && current.get(`${e.profile}|${e.symbol}`) === e.rules) out.push(e);
  }
  return out.slice(0, LEDGER_MAX_ENTRIES);
}

export function shouldRefreeze(state, now, everyDays = 6) {
  return !state || (now - state.frozenAt) >= everyDays * DAY;
}
