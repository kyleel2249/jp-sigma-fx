#!/usr/bin/env node
// Weekend research: backtests the live breakout/retest strategy on FX contracts over recent Bitget history, walks it
// forward (in-sample / out-of-sample), applies costs, ranks the results and keeps only the best.
// It places no orders and needs no exchange credentials (public market data only).
//
// The simulation and statistics live in functions/_lib/backtest-engine.js (unit-tested). This file fetches data, applies
// the gates, writes the report and optionally publishes.
//
// Output: <RESEARCH_OUT>/report.md and rankings.json. With PUBLISH_RANKINGS=true the ranking is posted to the backend,
// where the live scheduler uses it to bench every strategy that did not make the cut.
//
// Fresh data only: every run downloads the history again (nothing is cached between runs), and a symbol whose newest
// closed candle trails the market by more than RESEARCH_MAX_STALE_BARS bars (default 4, counted in market-open time) is
// not ranked: stale data is reported as a data defect, never silently backtested. See functions/_lib/data-freshness.js.
//
// Sample coverage: the research universe is wider than the symbols that may trade (RESEARCH_SYMBOLS, default the traded
// symbol plus the FX contracts the retest agents watch) and every strategy gets a pooled result across them. Every contract
// a retest agent can order is published (the live gate refuses a symbol the ranking does not list). Robustness measures are always reported; they change a verdict only for the
// check ids listed in RESEARCH_ENFORCE_CHECKS (default none, so live eligibility is unchanged unless you opt in).
import fs from 'node:fs';
import path from 'node:path';
import { evaluateFxBreakRetest, FX_RETEST_AGENTS } from '../functions/_lib/fx-break-retest.js';
import { normalizeBitgetKlines } from '../functions/_lib/exchanges.js';
import { RANKABLE_SYMBOLS } from '../functions/_lib/strategy-rankings.js';
import { TRADING_SYMBOLS } from '../functions/_lib/trading-universe.js';
import { DEFAULT_MAX_STALE_BARS, seriesFreshness } from '../functions/_lib/data-freshness.js';
import {
  M15, H1, SIM_DEFAULTS, ROBUSTNESS_THRESHOLDS, CHECK_IDS, simulateTrades, evaluateStrategy, pooledEvaluation, dataQuality, parseEnforce,
} from '../functions/_lib/backtest-engine.js';

const env = process.env;
const num = (name, fallback) => { const v = Number(env[name]); return Number.isFinite(v) && env[name] !== '' && env[name] !== undefined ? v : fallback; };
const BASE = 'https://api.bitget.com';
const DAYS = num('RESEARCH_DAYS', 90);
const FEE_PCT = num('RESEARCH_FEE_PCT_PER_SIDE', SIM_DEFAULTS.feePctPerSide);
const SLIPPAGE_PCT = num('RESEARCH_SLIPPAGE_PCT_PER_SIDE', SIM_DEFAULTS.slippagePctPerSide);
const MAX_STALE_BARS = Math.max(0, Math.floor(num('RESEARCH_MAX_STALE_BARS', DEFAULT_MAX_STALE_BARS)));
const OUT = env.RESEARCH_OUT || 'weekend-research';
const MAX_HOLD_BARS = SIM_DEFAULTS.maxHoldBars, IN_SAMPLE_SHARE = SIM_DEFAULTS.inSampleShare;
const ENTRY_MODEL = env.RESEARCH_ENTRY_MODEL || SIM_DEFAULTS.entryModel;
const FOLDS = Math.max(2, Math.floor(num('RESEARCH_FOLDS', 4)));
const BOOT = { iterations: Math.max(200, Math.floor(num('RESEARCH_BOOTSTRAP_ITERATIONS', 2000))), seed: num('RESEARCH_BOOTSTRAP_SEED', 12345), confidence: num('RESEARCH_CONFIDENCE', 0.8) };
const THRESHOLDS = {
  maxMissingShare: num('RESEARCH_MAX_MISSING_SHARE', ROBUSTNESS_THRESHOLDS.maxMissingShare),
  recommendedTrades: num('RESEARCH_RECOMMENDED_TRADES', ROBUSTNESS_THRESHOLDS.recommendedTrades),
  minPositiveFoldShare: num('RESEARCH_MIN_POSITIVE_FOLD_SHARE', ROBUSTNESS_THRESHOLDS.minPositiveFoldShare),
  minActiveWeekShare: num('RESEARCH_MIN_ACTIVE_WEEK_SHARE', ROBUSTNESS_THRESHOLDS.minActiveWeekShare),
  maxTopWinShare: num('RESEARCH_MAX_TOP_WIN_SHARE', ROBUSTNESS_THRESHOLDS.maxTopWinShare),
};
const { enforce: ENFORCE, unknown: UNKNOWN_ENFORCE } = parseEnforce(env.RESEARCH_ENFORCE_CHECKS);
const GATES = {
  minTotalTrades: num('RESEARCH_MIN_TRADES', 15),
  minOosTrades: num('RESEARCH_MIN_OOS_TRADES', 6),
  minOosProfitFactor: num('RESEARCH_MIN_OOS_PF', 1.3),
  minOosExpectancyR: num('RESEARCH_MIN_OOS_EXPECTANCY_R', 0.1),
  maxOosDrawdownR: num('RESEARCH_MAX_OOS_DRAWDOWN_R', 6),
};
// strategyId 'fx-break-retest' is what the live scheduler runs. The variants are research only: they can win the
// ranking as promotion candidates but the live scheduler cannot trade them until the code is changed.
const STRATEGIES = [
  { id: 'fx-break-retest', config: {}, deployable: true },
  { id: 'gold-breakout-retest-rr3', config: { minRewardRisk: 3 }, deployable: false },
  { id: 'gold-breakout-retest-wide-retest', config: { retestToleranceAtr: 0.4 }, deployable: false },
];
const CONTRACT = /^[A-Z0-9]{2,16}USDT$/;
const RESEARCH_SYMBOLS = (env.RESEARCH_SYMBOLS
  ? env.RESEARCH_SYMBOLS.split(',').map((s) => s.trim().toUpperCase()).filter((s) => CONTRACT.test(s))
  : [...new Set([...TRADING_SYMBOLS, ...FX_RETEST_AGENTS.map((a) => a.contract)])]);
const isLiveSymbol = (symbol) => RANKABLE_SYMBOLS.includes(symbol);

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
  const maxPages = Math.max(120, Math.ceil((days * 86_400_000 / step + warmupBars) / 200) + 10); // enough pages for RESEARCH_DAYS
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

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const pct = (x, d = 0) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : 'n/a');
const ci = (c) => (c ? `${f(c.lower)} to ${f(c.upper)}` : 'n/a');
const simOptions = { feePctPerSide: FEE_PCT, slippagePctPerSide: SLIPPAGE_PCT, maxHoldBars: MAX_HOLD_BARS, entryModel: ENTRY_MODEL };

async function main() {
  if (!['signal', 'next_open'].includes(ENTRY_MODEL)) { console.error(`RESEARCH_ENTRY_MODEL must be signal or next_open, not "${ENTRY_MODEL}".`); process.exit(1); }
  fs.mkdirSync(OUT, { recursive: true });
  const runs = [];
  const dataNotes = [];
  const freshness = [];
  const pools = new Map(STRATEGIES.map((s) => [s.id, []]));
  for (const symbol of RESEARCH_SYMBOLS) {
    const [m15, h1] = await Promise.all([fetchHistory(symbol, '15m', DAYS, 260), fetchHistory(symbol, '1H', DAYS, 220)]);
    const checkedAt = Date.now();
    const f15 = seriesFreshness({ bars: m15, stepMs: M15, now: checkedAt, maxLagBars: MAX_STALE_BARS });
    const f1h = seriesFreshness({ bars: h1, stepMs: H1, now: checkedAt, maxLagBars: MAX_STALE_BARS });
    freshness.push({ symbol, fresh: f15.fresh && f1h.fresh, last15mBarAt: f15.lastBarIso, lag15mBars: f15.lagBars, last1hBarAt: f1h.lastBarIso, lag1hBars: f1h.lagBars });
    const thin = m15.length < 3000 || h1.length < 400;
    const stale = !thin && !(f15.fresh && f1h.fresh);
    if (thin || stale) {
      const code = thin ? 'insufficient_history' : 'stale_data';
      dataNotes.push(stale
        ? `${symbol}: stale data (newest closed 15m bar ${f15.lastBarIso}, ${f15.lagBars} bars behind; newest 1H bar ${f1h.lastBarIso}, ${f1h.lagBars} bars behind; limit ${MAX_STALE_BARS}); not ranked`
        : `${symbol}: insufficient history (${m15.length} x 15m, ${h1.length} x 1H); not ranked`);
      for (const s of STRATEGIES) runs.push({ strategy: s, symbol, insufficient: true, insufficientCode: code, evidence: {
        classification: 'insufficient_evidence', eligibleForControlledForwardTest: true, eligibleForLivePromotion: false,
        explanation: stale
          ? 'The newest closed candle is older than the freshness limit, so the data does not describe the current market. Refresh the feed and rerun; this is a data defect, not a strategy failure.'
          : 'Insufficient historical coverage to evaluate this strategy. Repair or extend the data window, then continue controlled forward testing; this is not a strategy failure.',
        reasons: [{ code, category: stale ? 'data' : 'sample', measured: { m15: m15.length, h1: h1.length, lag15mBars: f15.lagBars, lag1hBars: f1h.lagBars },
          required: stale ? { maxLagBars: MAX_STALE_BARS } : { m15: 3000, h1: 400 } }],
      } });
      continue;
    }
    const startT = m15[0].t, endT = m15.at(-1).t;
    const q15 = dataQuality(m15, M15), q1h = dataQuality(h1, H1);
    const quality = { ...q15, missingShare: Math.max(q15.missingShare, q1h.missingShare), missing1h: q1h.missingBars };
    dataNotes.push(`${symbol}: ${m15.length} x 15m bars, ${new Date(startT).toISOString().slice(0, 10)} to ${new Date(endT).toISOString().slice(0, 10)}; missing ${pct(quality.missingShare, 1)} (largest gap ${q15.largestGapBars} bars, ${q15.weekendClosures} weekend closures); fresh (${f15.lagBars} bars behind)`);
    for (const s of STRATEGIES) {
      const trades = simulateTrades({ symbol, m15, h1, config: s.config, evaluator: evaluateFxBreakRetest, options: simOptions });
      const evaluation = evaluateStrategy({
        trades, startT, endT, gates: GATES,
        options: { inSampleShare: IN_SAMPLE_SHARE, folds: FOLDS, bootstrap: BOOT, thresholds: THRESHOLDS, enforce: ENFORCE, quality },
      });
      pools.get(s.id).push({ trades, startT, endT });
      runs.push({ strategy: s, symbol, ...evaluation });
    }
  }
  if (runs.filter((r) => isLiveSymbol(r.symbol)).every((r) => r.insufficient)) {
    console.error('The traded symbol had too little fresh history; nothing was ranked or published.\n' + dataNotes.join('\n'));
    process.exit(1);
  }

  const eligible = [], benched = [], candidates = [];
  for (const symbol of RESEARCH_SYMBOLS) {
    const forSymbol = runs.filter((r) => r.symbol === symbol && !r.insufficient && r.passed).sort((a, b) => b.score - a.score);
    const bestDeployable = forSymbol.find((r) => r.strategy.deployable);
    if (bestDeployable) eligible.push({ strategyId: bestDeployable.strategy.id, symbol, score: Number(bestDeployable.score.toFixed(4)), oos: bestDeployable.oos });
    const winner = forSymbol[0];
    if (winner && !winner.strategy.deployable && (!bestDeployable || winner.score > bestDeployable.score)) {
      candidates.push({ strategyId: winner.strategy.id, symbol, score: Number(winner.score.toFixed(4)) });
    }
  }
  for (const r of runs) {
    if (!r.strategy.deployable) continue;
    if (!eligible.some((e) => e.strategyId === r.strategy.id && e.symbol === r.symbol)) {
      benched.push({ strategyId: r.strategy.id, symbol: r.symbol, reasons: r.insufficient ? [r.insufficientCode || 'insufficient_history'] : r.reasons });
    }
  }
  const pooled = STRATEGIES.map((s) => ({ strategy: s, result: pooledEvaluation(pools.get(s.id), GATES, { inSampleShare: IN_SAMPLE_SHARE, folds: FOLDS, bootstrap: BOOT, thresholds: THRESHOLDS }) }))
    .filter((p) => p.result);

  const summary = (r) => r.insufficient ? { insufficient: true } : {
    trades: r.all.trades, oos: r.oos, oosDoubleCosts: r.oosDoubleCosts, passed: r.passed, reasons: r.reasons,
    evidence: r.evidence,
    positiveFolds: r.walkForward.positiveFolds, folds: r.walkForward.folds.length, confidence: r.confidence,
    coverage: r.coverage, quality: r.quality, warnings: r.robustness.warnings,
  };
  const payload = { generatedAt: new Date().toISOString(), periodDays: DAYS, costModel: { feePctPerSide: FEE_PCT, slippagePctPerSide: SLIPPAGE_PCT, entryModel: ENTRY_MODEL },
    maxStaleBars: MAX_STALE_BARS, dataFreshness: freshness,
    gates: GATES, enforcedChecks: ENFORCE, symbols: RESEARCH_SYMBOLS, eligible, benched, candidates,
    research: runs.map((r) => ({ symbol: r.symbol, strategyId: r.strategy.id, ...summary(r) })),
    pooled: pooled.map((p) => ({ strategyId: p.strategy.id, symbols: p.result.symbols, trades: p.result.all.trades, oos: p.result.oos, confidence: p.result.confidence, warnings: p.result.robustness.warnings })) };
  fs.writeFileSync(path.join(OUT, 'rankings.json'), JSON.stringify(payload, null, 2));

  const lines = [
    `# Weekend research ${payload.generatedAt.slice(0, 10)}`, '',
    `Backtest of the live breakout/retest strategy on ${RESEARCH_SYMBOLS.length} FX contract${RESEARCH_SYMBOLS.length === 1 ? '' : 's'} over the last ${DAYS} days of Bitget USDT-futures history, downloaded fresh for this run.`,
    `Costs: ${FEE_PCT}% fee + ${SLIPPAGE_PCT}% slippage per side. Entry model: ${ENTRY_MODEL === 'next_open' ? 'next bar open' : 'signal price'}. A bar touching both stop and target counts as the stop. First ${IN_SAMPLE_SHARE * 100}% of the period is in-sample, the rest out-of-sample.`,
    `Freshness gate: a contract whose newest closed candle trails the market by more than ${MAX_STALE_BARS} bars (market-open time) is not ranked.`,
    `Published contracts: ${RANKABLE_SYMBOLS.join(', ')}. Any other contract only widens the sample.`, '',
    '## Data', ...dataNotes.map((d) => `- ${d}`), '',
    '## Results (R = multiples of the trade risk)', '',
    '| Symbol | Strategy | Trades | OOS trades | OOS win% | OOS PF | OOS exp R | OOS exp R @2x costs | OOS max DD R | Evidence classification |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...runs.map((r) => r.insufficient
      ? `| ${r.symbol} | ${r.strategy.id} | - | - | - | - | - | - | - | INSUFFICIENT EVIDENCE |`
      : `| ${r.symbol} | ${r.strategy.id}${r.strategy.deployable ? '' : ' (research only)'} | ${r.all.trades} | ${r.oos.trades} | ${f(r.oos.winRate * 100, 0)} | ${f(r.oos.profitFactor)} | ${f(r.oos.expectancyR)} | ${f(r.oosDoubleCosts.expectancyR)} | ${f(r.oos.maxDrawdownR)} | ${r.evidence.classification} |`),
    '',
    '## Discarded ideas and rejected strategy explanations',
    '',
    'A low sample is not a losing strategy. Technical/data defects are not performance failures. The following lines preserve the actual disposition and the measured evidence for every strategy that did not pass:',
    ...runs.filter((r) => r.insufficient || !r.passed).flatMap((r) => {
      const e = r.evidence || { classification: 'genuine_failure', explanation: 'Validation failed; inspect reason codes.' };
      const reasons = r.insufficient ? e.reasons.map((x) => x.code) : r.reasons;
      return [
        `### ${r.symbol} — ${r.strategy.id}: ${e.classification}`,
        e.explanation,
        ...reasons.map((reason) => `- ${reason}`),
        `- Observed sample: ${r.insufficient ? `${r.evidence.reasons[0].measured.m15} 15m candles / ${r.evidence.reasons[0].measured.h1} 1h candles` : `${r.all.trades} total trades / ${r.oos.trades} out-of-sample trades`}.`,
        `- Controlled forward-test eligible: ${e.eligibleForControlledForwardTest ? 'yes' : 'no'}; Live promotion eligible from this report: no.`,
        '',
      ];
    }),
    '', `## Sample coverage and robustness (${FOLDS} walk-forward windows, ${pct(BOOT.confidence)} bootstrap interval)`, '',
    'Always reported. A warning changes a verdict only if its id is in RESEARCH_ENFORCE_CHECKS' + (ENFORCE.length ? ` (now: ${ENFORCE.join(', ')}).` : ' (now: none).'), '',
    '| Symbol | Strategy | Trades / 30d | Positive windows | OOS net exp R (interval) | Weeks with a trade | Top win share | Longs / shorts | Missing bars | Warnings |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...runs.filter((r) => !r.insufficient).map((r) => `| ${r.symbol} | ${r.strategy.id} | ${f(r.coverage.tradesPer30d, 1)} | ${r.walkForward.positiveFolds}/${r.walkForward.folds.length} | ${ci(r.confidence)} | ${pct(r.coverage.activeWeekShare)} | ${pct(r.coverage.topWinShare)} | ${r.coverage.longs} / ${r.coverage.shorts} | ${pct(r.quality?.missingShare, 1)} | ${r.robustness.warnings.join(', ') || 'none'} |`),
    '', '## Pooled across symbols (research only; never published)', '',
    '| Strategy | Symbols | Trades | OOS trades | OOS PF | OOS exp R | OOS net exp R (interval) | Warnings |', '|---|---|---|---|---|---|---|---|',
    ...(pooled.length ? pooled.map((p) => `| ${p.strategy.id}${p.strategy.deployable ? '' : ' (research only)'} | ${p.result.symbols} | ${p.result.all.trades} | ${p.result.oos.trades} | ${f(p.result.oos.profitFactor)} | ${f(p.result.oos.expectancyR)} | ${ci(p.result.confidence)} | ${p.result.robustness.warnings.join(', ') || 'none'} |`) : ['| none | | | | | | | |']),
    '', '## Live next week (best only)',
    eligible.filter((e) => isLiveSymbol(e.symbol)).length ? eligible.filter((e) => isLiveSymbol(e.symbol)).map((e) => `- ${e.symbol}: ${e.strategyId} (score ${e.score})`).join('\n') : '- None. No strategy passed every gate, so the live scheduler stays benched until a later weekend ranks one.',
    '', '## Passed but not tradable (research symbols)',
    eligible.filter((e) => !isLiveSymbol(e.symbol)).length ? eligible.filter((e) => !isLiveSymbol(e.symbol)).map((e) => `- ${e.symbol}: ${e.strategyId} (score ${e.score})`).join('\n') : '- None.',
    '', '## Promotion candidates (not live; need a code change)',
    candidates.length ? candidates.map((c) => `- ${c.symbol}: ${c.strategyId} (score ${c.score})`).join('\n') : '- None.', '',
    '## Limits', '- Backtests use completed candles with no order-book or latency model; treat results as a filter, not a forecast.',
    '- Few trades means wide uncertainty: read the interval and the warnings, not only the verdict.',
    '- The server scheduler only journals retest signals; orders are placed by the app.',
    ...(UNKNOWN_ENFORCE.length ? ['', `Warning: unknown RESEARCH_ENFORCE_CHECKS ignored: ${UNKNOWN_ENFORCE.join(', ')}. Known ids: ${CHECK_IDS.join(', ')}.`] : []), '',
  ];
  fs.writeFileSync(path.join(OUT, 'report.md'), lines.join('\n'));
  console.log(lines.join('\n'));

  if (String(env.PUBLISH_RANKINGS).toLowerCase() === 'true') {
    if (!env.BACKEND_BASE_URL || !env.DEPT_RUNNER_TOKEN) { console.error('PUBLISH_RANKINGS needs BACKEND_BASE_URL and DEPT_RUNNER_TOKEN'); process.exit(1); }
    const response = await fetch(`${env.BACKEND_BASE_URL.replace(/\/+$/, '')}/api/strategy/rankings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gold-scheduler-token': env.DEPT_RUNNER_TOKEN },
      body: JSON.stringify({ periodDays: DAYS, eligible: eligible.filter((e) => isLiveSymbol(e.symbol)), benched: benched.filter((b) => isLiveSymbol(b.symbol)) }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!response?.ok || !body?.ok) { console.error(`Publishing the ranking failed (HTTP ${response?.status ?? 'none'}): ${body?.error ?? 'no response'}`); process.exit(1); }
    console.log(`Ranking published: ${body.eligible} eligible, ${body.benched} benched.`);
  }
}

main().catch((error) => { console.error('Weekend research failed:', error?.message || error); process.exit(1); });
