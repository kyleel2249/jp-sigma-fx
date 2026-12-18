#!/usr/bin/env node
// Weekend lab: automatic backtesting and forward-testing for the Live fill profile.
// It places no orders, needs no exchange credentials (public Bitget market data only) and changes no live setting.
//
// Selected pairs only: RESEARCH_SYMBOLS must be the exact pairs currently selected in the app (the workflow resolves them
// with scripts/selected-pairs.mjs). There is no default universe and no widening to every agent's contract; a missing or
// empty list aborts the run. A forward-test entry whose pair is no longer selected is paused (its trades are kept), not run.
//
// What it does each run:
//  1. Backtests the live breakout/retest strategy and a small research sweep (reward:risk and retest tolerance) on every
//     selected symbol, once per profile (live = next-bar-open fills with extra slippage).
//  2. Reports walk-forward folds, a bootstrap interval (also adjusted for the number of settings tried), parameter
//     stability, Monte Carlo drawdown, and a capped fractional-Kelly risk figure.
//  3. Forward-tests the rules frozen at the previous weekend: only trades after the freeze time count, compared with what
//     the backtest expected. A new snapshot is frozen when the last one is at least LAB_FREEZE_EVERY_DAYS old.
//
// Fresh data only: history is downloaded again on every run, and a symbol whose newest closed candle trails the market by
// more than RESEARCH_MAX_STALE_BARS bars (default 4, market-open time) is not tested. Stale forward-test entries are
// removed: a symbol that left the research universe, or rules that changed, end the entry and force a new snapshot; a
// symbol that only lacks fresh data this run is paused (its recorded trades are kept, but no verdict is given until fresh
// data returns). See functions/_lib/data-freshness.js.
//
// Output: <LAB_OUT>/report.md, lab.json, summary.txt. State: LAB_STATE_FILE (kept between runs by the workflow cache).
// Nothing here is published to the backend, so it can never bench or enable a live strategy.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateFxBreakRetest } from '../functions/_lib/fx-break-retest.js';
import { normalizeBitgetKlines } from '../functions/_lib/exchanges.js';
import { DEFAULT_MAX_STALE_BARS, seriesFreshness, pruneForwardEntries } from '../functions/_lib/data-freshness.js';
import {
  M15, H1, SIM_DEFAULTS, ROBUSTNESS_THRESHOLDS, simulateTrades, evaluateStrategy, dataQuality, bootstrapMean,
} from '../functions/_lib/backtest-engine.js';
import {
  PROFILES, costFactor, scaleCosts, netResults, monteCarloRisk, fractionalKelly, parseNumberList, buildGrid,
  parameterStability, adjustedConfidence, forwardEvaluate, makeSnapshot, validateState, shouldRefreeze, mergeForwardTrades, carryForward,
} from '../functions/_lib/research-lab.js';

const env = process.env;
const num = (name, fallback) => { const v = Number(env[name]); return Number.isFinite(v) && env[name] !== '' && env[name] !== undefined ? v : fallback; };
const BASE = 'https://api.bitget.com';
const DAYS = num('RESEARCH_DAYS', 90);
const FEE_PCT = num('RESEARCH_FEE_PCT_PER_SIDE', SIM_DEFAULTS.feePctPerSide);
const SLIPPAGE_PCT = num('RESEARCH_SLIPPAGE_PCT_PER_SIDE', SIM_DEFAULTS.slippagePctPerSide);
const MAX_STALE_BARS = Math.max(0, Math.floor(num('RESEARCH_MAX_STALE_BARS', DEFAULT_MAX_STALE_BARS)));
const OUT = env.LAB_OUT || 'weekend-lab';
const STATE_FILE = env.LAB_STATE_FILE || 'lab-state/forward-state.json';
const FREEZE_EVERY_DAYS = num('LAB_FREEZE_EVERY_DAYS', 6);
const FORCE_FREEZE = String(env.LAB_FORCE_FREEZE).toLowerCase() === 'true';
const FORWARD_MIN_TRADES = Math.max(1, Math.floor(num('LAB_FORWARD_MIN_TRADES', 5)));
const IN_SAMPLE_SHARE = SIM_DEFAULTS.inSampleShare;
const FOLDS = Math.max(2, Math.floor(num('RESEARCH_FOLDS', 4)));
const BOOT = { iterations: Math.max(200, Math.floor(num('RESEARCH_BOOTSTRAP_ITERATIONS', 2000))), seed: num('RESEARCH_BOOTSTRAP_SEED', 12345), confidence: num('RESEARCH_CONFIDENCE', 0.8) };
const MC = { iterations: Math.max(200, Math.floor(num('LAB_MC_ITERATIONS', 2000))), seed: 777, ruinR: num('LAB_MC_RUIN_R', 10) };
const THRESHOLDS = {
  maxMissingShare: num('RESEARCH_MAX_MISSING_SHARE', ROBUSTNESS_THRESHOLDS.maxMissingShare),
  recommendedTrades: num('RESEARCH_RECOMMENDED_TRADES', ROBUSTNESS_THRESHOLDS.recommendedTrades),
  minPositiveFoldShare: num('RESEARCH_MIN_POSITIVE_FOLD_SHARE', ROBUSTNESS_THRESHOLDS.minPositiveFoldShare),
  minActiveWeekShare: num('RESEARCH_MIN_ACTIVE_WEEK_SHARE', ROBUSTNESS_THRESHOLDS.minActiveWeekShare),
  maxTopWinShare: num('RESEARCH_MAX_TOP_WIN_SHARE', ROBUSTNESS_THRESHOLDS.maxTopWinShare),
};
const GATES = {
  minTotalTrades: num('RESEARCH_MIN_TRADES', 15),
  minOosTrades: num('RESEARCH_MIN_OOS_TRADES', 6),
  minOosProfitFactor: num('RESEARCH_MIN_OOS_PF', 1.3),
  minOosExpectancyR: num('RESEARCH_MIN_OOS_EXPECTANCY_R', 0.1),
  maxOosDrawdownR: num('RESEARCH_MAX_OOS_DRAWDOWN_R', 6),
};
const RR_LIST = env.LAB_SWEEP_REWARD_RISK === undefined ? [2, 3] : parseNumberList(env.LAB_SWEEP_REWARD_RISK);
const TOL_LIST = env.LAB_SWEEP_RETEST_TOLERANCE_ATR === undefined ? [0.25, 0.4] : parseNumberList(env.LAB_SWEEP_RETEST_TOLERANCE_ATR);
const CONTRACT = /^[A-Z0-9]{2,16}USDT$/;
// Fail-closed: exactly the selected pairs, never a default or a wider universe.
const rawSymbols = String(env.RESEARCH_SYMBOLS || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
if (rawSymbols.length === 0) {
  throw new Error('RESEARCH_SYMBOLS is required: supply only the exact pairs currently selected in the app (run scripts/selected-pairs.mjs). The lab will not fall back to a wider universe.');
}
if (rawSymbols.some((s) => !CONTRACT.test(s))) {
  throw new Error('RESEARCH_SYMBOLS contains an invalid contract; expected comma-separated Bitget USDT contract symbols.');
}
const SYMBOLS = [...new Set(rawSymbols)];
const COSTS = { feePctPerSide: FEE_PCT, slippagePctPerSide: SLIPPAGE_PCT };
const simBase = { feePctPerSide: FEE_PCT, slippagePctPerSide: SLIPPAGE_PCT, maxHoldBars: SIM_DEFAULTS.maxHoldBars };

// Identifies the rules a forward sample was collected under: a change to the strategy, the simulator or the costs restarts it.
const RULES = crypto.createHash('sha256')
  .update(['../functions/_lib/fx-break-retest.js', '../functions/_lib/backtest-engine.js'].map((file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n'))
  .update(JSON.stringify(COSTS)).digest('hex').slice(0, 16);
const fingerprint = (config) => `${RULES}:${JSON.stringify(config)}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 3) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload?.code === '00000') return payload;
    } catch { /* retried */ }
    await sleep(400 * attempt);
  }
  return null;
}

/** Pages backwards through history-candles; falls back to the latest 1000 candles when history paging is refused. */
async function fetchHistory(symbol, granularity, days, warmupBars) {
  const step = granularity === '15m' ? M15 : H1;
  const since = Date.now() - days * 86_400_000 - warmupBars * step;
  const bars = new Map();
  let end = Date.now();
  const maxPages = Math.max(120, Math.ceil((days * 86_400_000 / step + warmupBars) / 200) + 10);
  for (let page = 0; page < maxPages; page++) {
    const payload = await getJson(`${BASE}/api/v2/mix/market/history-candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=${granularity}&endTime=${end}&limit=200`);
    const batch = payload ? normalizeBitgetKlines(payload) : null;
    if (!batch?.length) break;
    for (const bar of batch) bars.set(bar.t, bar);
    const oldest = Math.min(...batch.map((b) => b.t));
    if (oldest <= since || oldest >= end) break;
    end = oldest - 1;
    await sleep(120);
  }
  if (bars.size < 300) {
    const payload = await getJson(`${BASE}/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=${granularity}&limit=1000`);
    for (const bar of (payload ? normalizeBitgetKlines(payload) : []) || []) bars.set(bar.t, bar);
  }
  return [...bars.values()].sort((a, b) => a.t - b.t).filter((b) => b.t + step <= Date.now());
}

function loadState(file) {
  try { return validateState(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return null; }
}

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const pct = (x, d = 0) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : 'n/a');
const day = (t) => new Date(t).toISOString().slice(0, 10);

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  const previous = loadState(STATE_FILE);
  const grid = buildGrid({ minRewardRisk: RR_LIST, retestToleranceAtr: TOL_LIST });
  const data = new Map();
  const notes = [];
  const freshness = [];
  const runs = [];
  const tradeCache = new Map();

  const rawTrades = (symbol, config, entryModel) => {
    const key = `${symbol}|${entryModel}|${JSON.stringify(config)}`;
    if (!tradeCache.has(key)) {
      const d = data.get(symbol);
      tradeCache.set(key, simulateTrades({ symbol, m15: d.m15, h1: d.h1, config, evaluator: evaluateFxBreakRetest, options: { ...simBase, entryModel } }));
    }
    return tradeCache.get(key);
  };
  const profileTrades = (symbol, config, profile) => scaleCosts(rawTrades(symbol, config, profile.entryModel), costFactor(profile, COSTS));

  for (const symbol of SYMBOLS) {
    const [m15, h1] = await Promise.all([fetchHistory(symbol, '15m', DAYS, 260), fetchHistory(symbol, '1H', DAYS, 220)]);
    if (m15.length < 3000 || h1.length < 400) { notes.push(`${symbol}: insufficient history (${m15.length} x 15m, ${h1.length} x 1H); not tested`); continue; }
    const checkedAt = Date.now();
    const f15 = seriesFreshness({ bars: m15, stepMs: M15, now: checkedAt, maxLagBars: MAX_STALE_BARS });
    const f1h = seriesFreshness({ bars: h1, stepMs: H1, now: checkedAt, maxLagBars: MAX_STALE_BARS });
    freshness.push({ symbol, fresh: f15.fresh && f1h.fresh, last15mBarAt: f15.lastBarIso, lag15mBars: f15.lagBars, last1hBarAt: f1h.lastBarIso, lag1hBars: f1h.lagBars });
    if (!f15.fresh || !f1h.fresh) {
      notes.push(`${symbol}: stale data (newest closed 15m bar ${f15.lastBarIso}, ${f15.lagBars} bars behind; newest 1H bar ${f1h.lastBarIso}, ${f1h.lagBars} bars behind; limit ${MAX_STALE_BARS}); not tested`);
      continue;
    }
    data.set(symbol, { m15, h1 });
    const startT = m15[0].t, endT = m15.at(-1).t;
    const q15 = dataQuality(m15, M15), q1h = dataQuality(h1, H1);
    const quality = { ...q15, missingShare: Math.max(q15.missingShare, q1h.missingShare), missing1h: q1h.missingBars };
    notes.push(`${symbol}: ${m15.length} x 15m bars, ${day(startT)} to ${day(endT)}; missing ${pct(quality.missingShare, 1)}${quality.missingShare > THRESHOLDS.maxMissingShare ? ' (above the data-quality threshold; read results with care)' : ''}; fresh (${f15.lagBars} bars behind)`);
    const splitT = startT + (endT - startT) * IN_SAMPLE_SHARE;
    for (const profile of Object.values(PROFILES)) {
      const evals = [];
      for (const cfg of grid) {
        const trades = profileTrades(symbol, cfg.config, profile);
        const evaluation = evaluateStrategy({
          trades, startT, endT, gates: GATES,
          options: { inSampleShare: IN_SAMPLE_SHARE, folds: FOLDS, bootstrap: BOOT, thresholds: THRESHOLDS, enforce: [], quality },
        });
        const oosNet = trades.filter((t) => t.t >= splitT).map((t) => t.gross - t.costR);
        const adjusted = bootstrapMean(oosNet, { ...BOOT, confidence: adjustedConfidence(grid.length, BOOT.confidence) });
        const net = netResults(trades);
        evals.push({ symbol, profile: profile.id, cfg, evaluation, risk: monteCarloRisk(net, MC), kelly: fractionalKelly(net), adjLower: adjusted ? adjusted.lower : null });
      }
      const stability = parameterStability(evals.map((e) => ({ id: e.cfg.id, params: e.cfg.params, expectancyR: e.evaluation.oos.expectancyR })));
      for (const e of evals) { e.stability = stability.get(e.cfg.id); runs.push(e); }
    }
  }
  if (!runs.length) {
    console.error('No selected symbol had enough fresh history; nothing was tested.\n' + notes.join('\n'));
    process.exit(1);
  }

  // Stale forward-test entries leave the ledger: changed rules end the entry (and force a new snapshot below). An entry
  // whose pair is no longer selected, or that only lacks fresh data this run, is paused with its recorded trades untouched
  // and is not simulated or given a verdict.
  const pruned = previous
    ? pruneForwardEntries(previous.entries, { universe: SYMBOLS, activeSymbols: [...data.keys()], fingerprintOf: (entry) => fingerprint(entry.config) })
    : { kept: [], paused: [], dropped: [] };

  // Forward test: every frozen entry keeps a ledger of the trades its rules produced after it was first frozen.
  const forward = [];
  for (const entry of pruned.kept) {
    if (!SYMBOLS.includes(entry.symbol)) { forward.push({ entry, forward: null, verdict: 'paused_not_selected' }); continue; }
    entry.trades = mergeForwardTrades(entry.trades, profileTrades(entry.symbol, entry.config, PROFILES[entry.profile]), entry.since);
    entry.rules = RULES;
    entry.fingerprint = fingerprint(entry.config);
    forward.push({ entry, ...forwardEvaluate({ trades: entry.trades, frozenAt: entry.since, expected: entry.expected, minTrades: FORWARD_MIN_TRADES }) });
  }
  for (const entry of pruned.paused) forward.push({ entry, forward: null, verdict: SYMBOLS.includes(entry.symbol) ? 'paused_no_fresh_data' : 'paused_not_selected' });

  // Freeze a new snapshot when the last one is old enough or stale entries were removed; other runs only extend the ledger.
  const refreeze = FORCE_FREEZE || shouldRefreeze(previous, now, FREEZE_EVERY_DAYS) || pruned.dropped.length > 0;
  let activeState = previous;
  if (refreeze) {
    const entries = [];
    for (const profile of Object.values(PROFILES)) {
      for (const symbol of data.keys()) {
        const rows = runs.filter((r) => r.profile === profile.id && r.symbol === symbol);
        const base = rows.find((r) => r.cfg.base);
        const best = rows.filter((r) => !r.cfg.base && r.evaluation.passed).sort((a, b) => b.evaluation.score - a.evaluation.score)[0];
        for (const r of [base, best]) {
          if (!r) continue;
          const o = r.evaluation.oos;
          entries.push({ profile: profile.id, symbol, strategyId: r.cfg.id, config: r.cfg.config, deployable: r.cfg.base, rules: RULES, fingerprint: fingerprint(r.cfg.config), expected: { expectancyR: o.expectancyR, profitFactor: o.profitFactor, trades: o.trades } });
        }
      }
    }
    activeState = makeSnapshot({ now, entries: carryForward(previous, entries, now) });
  }
  // Saved on every run, so trades are kept even after they leave the history window.
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(activeState, null, 2));

  const candidates = runs.filter((r) => !r.cfg.base && r.evaluation.passed && r.stability?.stable !== false && r.adjLower !== null && r.adjLower > 0);
  const tally = (v) => forward.filter((x) => x.verdict === v).length;
  const passedBy = (p) => `${runs.filter((r) => r.profile === p && r.evaluation.passed).length}/${runs.filter((r) => r.profile === p).length}`;
  const removedStale = pruned.dropped.map((d) => `${d.entry.profile} ${d.entry.symbol} ${d.entry.strategyId} (${d.reason})`);

  const lines = [
    `# Weekend lab ${new Date(now).toISOString().slice(0, 10)}`, '',
    `Research only: no orders are placed, no credentials are used and no live setting is changed. ${DAYS} days of Bitget USDT-futures history downloaded fresh for this run, ${SYMBOLS.length} selected contract${SYMBOLS.length === 1 ? '' : 's'} (${SYMBOLS.join(', ')}), ${grid.length} setting${grid.length === 1 ? '' : 's'} per profile.`,
    `Pairs analysed: only the selected pairs listed above. No other pair was downloaded, backtested or forward-tested.`,
    `Costs: ${FEE_PCT}% fee + ${SLIPPAGE_PCT}% slippage per side. **Live profile**: next bar open and slippage x${PROFILES.live.slippageMultiple}. These are models of each mode's fills, not recorded fills.`,
    `Freshness gate: a contract whose newest closed candle trails the market by more than ${MAX_STALE_BARS} bars (market-open time) is not tested.`, '',
    '## Data', ...notes.map((n) => `- ${n}`), '',
    '## Backtest by profile (R = multiples of the trade risk; OOS = out-of-sample)', '',
    '| Profile | Symbol | Setting | Trades | OOS trades | OOS PF | OOS exp R | Interval low (adjusted) | Param stability | MC drawdown p95 R | Capped Kelly risk | Verdict |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...runs.map((r) => `| ${r.profile} | ${r.symbol} | ${r.cfg.id}${r.cfg.base ? ' (live strategy)' : ' (research)'} | ${r.evaluation.all.trades} | ${r.evaluation.oos.trades} | ${f(r.evaluation.oos.profitFactor)} | ${f(r.evaluation.oos.expectancyR)} | ${f(r.adjLower)} | ${r.stability?.stable === null || r.stability === undefined ? 'n/a' : r.stability.stable ? 'stable' : 'fragile'} | ${f(r.risk?.drawdownR.p95)} | ${r.kelly ? pct(r.kelly.suggestedRiskFraction, 2) : 'n/a'} | ${r.evaluation.passed ? 'PASS' : r.evaluation.reasons.join(', ')} |`),
    '', '## Forward test',
    previous
      ? `Each row counts trades since its rules were first frozen and keeps them across weeks; changed rules start again (verdict needs at least ${FORWARD_MIN_TRADES} trades). A paused row has no fresh data this run, or its pair is no longer selected: its recorded trades are kept and it gets no new verdict. It resumes if the pair is selected again.`
      : 'No earlier snapshot exists, so there is nothing to forward-test yet. This run froze the first one; results start next weekend.',
    '',
    ...(forward.length ? [
      '| Profile | Symbol | Setting | Since | Forward trades | Forward exp R | Forward PF | Expected OOS exp R | Verdict |', '|---|---|---|---|---|---|---|---|---|',
      ...forward.map((x) => `| ${x.entry.profile} | ${x.entry.symbol} | ${x.entry.strategyId}${x.entry.deployable ? ' (live strategy)' : ' (research)'} | ${day(x.entry.since)} | ${x.forward ? x.forward.trades : 'n/a'} | ${x.forward ? f(x.forward.expectancyR) : 'n/a'} | ${x.forward ? f(x.forward.profitFactor) : 'n/a'} | ${f(x.entry.expected?.expectancyR)} | ${x.verdict} |`),
    ] : []),
    ...(removedStale.length ? ['', `Removed stale forward-test entries: ${removedStale.join('; ')}.`] : []),
    '', refreeze ? `A new snapshot was frozen at ${activeState.frozenAtIso} with ${activeState.entries.length} entries.` : `Snapshot kept (frozen ${activeState.frozenAtIso.slice(0, 10)}); the next one is due after ${FREEZE_EVERY_DAYS} days.`,
    '', '## Promotion candidates (research only)',
    candidates.length
      ? candidates.map((r) => `- ${r.profile} ${r.symbol}: ${r.cfg.id} (OOS exp R ${f(r.evaluation.oos.expectancyR)}, adjusted interval low ${f(r.adjLower)}, ${r.stability?.stable === null ? 'no neighbours' : 'stable neighbours'}). Changing live parameters needs a deliberate code change.`).join('\n')
      : '- None. No research setting passed every gate with a stable neighbourhood and a positive adjusted interval.',
    '', '## Limits',
    '- Completed candles only, no order book or latency model. Treat results as a filter, not a forecast.',
    '- Several settings were tried per symbol, so the best looks better than it is; the adjusted interval and the forward test are the checks against that.',
    '- A forward verdict with few trades is weak evidence. Past results do not guarantee future profit.', '',
  ];
  fs.writeFileSync(path.join(OUT, 'report.md'), lines.join('\n'));
  fs.writeFileSync(path.join(OUT, 'lab.json'), JSON.stringify({
    generatedAt: new Date(now).toISOString(), periodDays: DAYS, selectedSymbols: SYMBOLS, gates: GATES, grid: grid.map((g) => ({ id: g.id, config: g.config })),
    maxStaleBars: MAX_STALE_BARS, dataFreshness: freshness, removedStaleForwardEntries: removedStale,
    runs: runs.map((r) => ({ profile: r.profile, symbol: r.symbol, strategyId: r.cfg.id, passed: r.evaluation.passed, reasons: r.evaluation.reasons, oos: r.evaluation.oos, confidence: r.evaluation.confidence, adjustedIntervalLow: r.adjLower, stability: r.stability, risk: r.risk, kelly: r.kelly })),
    forward: forward.map((x) => ({ profile: x.entry.profile, symbol: x.entry.symbol, strategyId: x.entry.strategyId, verdict: x.verdict, forward: x.forward, expected: x.entry.expected })),
    snapshot: activeState, candidates: candidates.map((r) => ({ profile: r.profile, symbol: r.symbol, strategyId: r.cfg.id })),
  }, null, 2));
  const summary = [
    `JP SIGMA FX weekend lab ${new Date(now).toISOString().slice(0, 10)} (research only, no orders)`,
    `Selected pairs analysed: ${SYMBOLS.join(', ')}.`,
    `Backtest gates passed: live ${passedBy('live')}.`,
    previous ? `Forward test (since ${day(Math.min(...previous.entries.map((e) => e.since), previous.frozenAt))}): holding ${tally('holding')}, degrading ${tally('degrading')}, failing ${tally('failing')}, insufficient ${tally('insufficient')}, paused ${tally('paused_no_fresh_data') + tally('paused_not_selected')}.` : 'Forward test: first snapshot frozen, results next weekend.',
    ...(removedStale.length ? [`Removed ${removedStale.length} stale forward-test entr${removedStale.length === 1 ? 'y' : 'ies'}.`] : []),
    `Promotion candidates: ${candidates.length}.`,
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'summary.txt'), summary + '\n');
  console.log(lines.join('\n'));
}

main().catch((error) => { console.error('Weekend lab failed:', error?.message || error); process.exit(1); });
