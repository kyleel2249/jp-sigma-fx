#!/usr/bin/env node
// Weekend research: backtests the live breakout/retest strategy on XAUT, SOL and SOPH over recent Bitget history,
// walks it forward (in-sample / out-of-sample), applies costs, ranks the results and keeps only the best.
// It places no orders and needs no exchange credentials (public market data only).
//
// Output: <RESEARCH_OUT>/report.md and rankings.json. With PUBLISH_RANKINGS=true the ranking is posted to the backend,
// where the live scheduler uses it to bench every strategy that did not make the cut.
import fs from 'node:fs';
import path from 'node:path';
import { evaluateGoldBreakoutRetest } from '../functions/_lib/gold-breakout-retest.js';
import { normalizeBitgetKlines } from '../functions/_lib/exchanges.js';
import { TRADING_SYMBOLS } from '../functions/_lib/trading-universe.js';

const env = process.env;
const num = (name, fallback) => { const v = Number(env[name]); return Number.isFinite(v) && env[name] !== '' && env[name] !== undefined ? v : fallback; };
const BASE = 'https://api.bitget.com';
const DAYS = num('RESEARCH_DAYS', 90);
const FEE_PCT = num('RESEARCH_FEE_PCT_PER_SIDE', 0.06);
const SLIPPAGE_PCT = num('RESEARCH_SLIPPAGE_PCT_PER_SIDE', 0.02);
const OUT = env.RESEARCH_OUT || 'weekend-research';
const M15 = 900_000, H1 = 3_600_000, MAX_HOLD_BARS = 96, IN_SAMPLE_SHARE = 0.6;
const GATES = {
  minTotalTrades: num('RESEARCH_MIN_TRADES', 15),
  minOosTrades: num('RESEARCH_MIN_OOS_TRADES', 6),
  minOosProfitFactor: num('RESEARCH_MIN_OOS_PF', 1.3),
  minOosExpectancyR: num('RESEARCH_MIN_OOS_EXPECTANCY_R', 0.1),
  maxOosDrawdownR: num('RESEARCH_MAX_OOS_DRAWDOWN_R', 6),
};
// strategyId 'gold-breakout-retest' is what the live scheduler runs. The variants are research only: they can win the
// ranking as promotion candidates but the live scheduler cannot trade them until the code is changed.
const STRATEGIES = [
  { id: 'gold-breakout-retest', config: {}, deployable: true },
  { id: 'gold-breakout-retest-rr3', config: { minRewardRisk: 3 }, deployable: false },
  { id: 'gold-breakout-retest-wide-retest', config: { retestToleranceAtr: 0.4 }, deployable: false },
];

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
  for (let page = 0; page < 120; page++) {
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

function backtest(symbol, m15, h1, config) {
  const trades = [];
  let hp = -1;
  let busyUntil = -1;
  for (let i = 60; i < m15.length - 1; i++) {
    const closeT = m15[i].t + M15;
    while (hp + 1 < h1.length && h1[hp + 1].t + H1 <= closeT) hp++;
    if (hp < 205 || i <= busyUntil) continue;
    const signal = evaluateGoldBreakoutRetest({
      symbol, config,
      candles15m: m15.slice(Math.max(0, i - 259), i + 1),
      candles1h: h1.slice(Math.max(0, hp - 399), hp + 1),
    });
    if (signal.decision !== 'BUY' && signal.decision !== 'SELL') continue;
    const dir = signal.decision === 'BUY' ? 1 : -1;
    const { entry, stopLoss, takeProfit } = signal;
    const risk = (entry - stopLoss) * dir;
    if (!(risk > 0)) continue;
    let exitIdx = -1, gross = 0;
    const last = Math.min(i + MAX_HOLD_BARS, m15.length - 1);
    for (let j = i + 1; j <= last; j++) {
      const bar = m15[j];
      const hitStop = dir > 0 ? bar.l <= stopLoss : bar.h >= stopLoss;
      const hitTarget = dir > 0 ? bar.h >= takeProfit : bar.l <= takeProfit;
      if (hitStop) { exitIdx = j; gross = -1; break; } // a bar touching both counts as the stop: conservative
      if (hitTarget) { exitIdx = j; gross = (takeProfit - entry) * dir / risk; break; }
      if (j === last && last === i + MAX_HOLD_BARS) { exitIdx = j; gross = (bar.c - entry) * dir / risk; }
    }
    if (exitIdx < 0) continue; // still open when the data ends: not counted
    const costR = (2 * (FEE_PCT + SLIPPAGE_PCT) / 100 * entry) / risk;
    trades.push({ t: m15[i].t, gross, costR });
    busyUntil = exitIdx;
  }
  return trades;
}

function stats(trades, costMultiple = 1) {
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

function evaluate(trades, startT, endT) {
  const splitT = startT + (endT - startT) * IN_SAMPLE_SHARE;
  const inSample = trades.filter((t) => t.t < splitT);
  const oos = trades.filter((t) => t.t >= splitT);
  const all = stats(trades), is = stats(inSample), out = stats(oos), out2x = stats(oos, 2);
  const reasons = [];
  if (all.trades < GATES.minTotalTrades) reasons.push(`only_${all.trades}_trades_need_${GATES.minTotalTrades}`);
  if (out.trades < GATES.minOosTrades) reasons.push(`only_${out.trades}_out_of_sample_trades_need_${GATES.minOosTrades}`);
  if (out.trades && out.profitFactor < GATES.minOosProfitFactor) reasons.push('out_of_sample_profit_factor_too_low');
  if (out.trades && out.expectancyR < GATES.minOosExpectancyR) reasons.push('out_of_sample_expectancy_too_low');
  if (out.trades && out2x.expectancyR <= 0) reasons.push('not_profitable_at_double_costs');
  if (is.trades && is.expectancyR <= 0) reasons.push('in_sample_expectancy_not_positive');
  if (out.maxDrawdownR > GATES.maxOosDrawdownR) reasons.push('out_of_sample_drawdown_too_deep');
  return { all, inSample: is, oos: out, oosDoubleCosts: out2x, passed: reasons.length === 0, reasons,
    score: out.trades ? out2x.expectancyR * Math.sqrt(out.trades) : -99 };
}

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const runs = [];
  const dataNotes = [];
  for (const symbol of TRADING_SYMBOLS) {
    const [m15, h1] = await Promise.all([fetchHistory(symbol, '15m', DAYS, 260), fetchHistory(symbol, '1H', DAYS, 220)]);
    if (m15.length < 3000 || h1.length < 400) {
      dataNotes.push(`${symbol}: insufficient history (${m15.length} x 15m, ${h1.length} x 1H); not ranked`);
      for (const s of STRATEGIES) runs.push({ strategy: s, symbol, insufficient: true });
      continue;
    }
    const startT = m15[0].t, endT = m15.at(-1).t;
    dataNotes.push(`${symbol}: ${m15.length} x 15m bars, ${new Date(startT).toISOString().slice(0, 10)} to ${new Date(endT).toISOString().slice(0, 10)}`);
    for (const s of STRATEGIES) runs.push({ strategy: s, symbol, ...evaluate(backtest(symbol, m15, h1, s.config), startT, endT) });
  }
  if (runs.every((r) => r.insufficient)) {
    console.error('No symbol had enough history; nothing was ranked or published.\n' + dataNotes.join('\n'));
    process.exit(1);
  }

  const eligible = [], benched = [], candidates = [];
  for (const symbol of TRADING_SYMBOLS) {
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
      benched.push({ strategyId: r.strategy.id, symbol: r.symbol, reasons: r.insufficient ? ['insufficient_history'] : r.reasons });
    }
  }

  const payload = { generatedAt: new Date().toISOString(), periodDays: DAYS, costModel: { feePctPerSide: FEE_PCT, slippagePctPerSide: SLIPPAGE_PCT }, gates: GATES, eligible, benched, candidates };
  fs.writeFileSync(path.join(OUT, 'rankings.json'), JSON.stringify(payload, null, 2));

  const lines = [
    `# Weekend research ${payload.generatedAt.slice(0, 10)}`, '',
    `Backtest of the live breakout/retest strategy on XAUT, SOL and SOPH over the last ${DAYS} days of Bitget USDT-futures history.`,
    `Costs: ${FEE_PCT}% fee + ${SLIPPAGE_PCT}% slippage per side. A bar touching both stop and target counts as the stop. First ${IN_SAMPLE_SHARE * 100}% of the period is in-sample, the rest out-of-sample.`, '',
    '## Data', ...dataNotes.map((d) => `- ${d}`), '',
    '## Results (R = multiples of the trade risk)', '',
    '| Symbol | Strategy | Trades | OOS trades | OOS win% | OOS PF | OOS exp R | OOS exp R @2x costs | OOS max DD R | Verdict |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...runs.map((r) => r.insufficient
      ? `| ${r.symbol} | ${r.strategy.id} | - | - | - | - | - | - | - | insufficient history |`
      : `| ${r.symbol} | ${r.strategy.id}${r.strategy.deployable ? '' : ' (research only)'} | ${r.all.trades} | ${r.oos.trades} | ${f(r.oos.winRate * 100, 0)} | ${f(r.oos.profitFactor)} | ${f(r.oos.expectancyR)} | ${f(r.oosDoubleCosts.expectancyR)} | ${f(r.oos.maxDrawdownR)} | ${r.passed ? 'PASS' : r.reasons.join(', ')} |`),
    '', '## Live next week (best only)',
    eligible.length ? eligible.map((e) => `- ${e.symbol}: ${e.strategyId} (score ${e.score})`).join('\n') : '- None. No strategy passed every gate, so the live scheduler stays benched until a later weekend ranks one.',
    '', '## Promotion candidates (not live; need a code change)',
    candidates.length ? candidates.map((c) => `- ${c.symbol}: ${c.strategyId} (score ${c.score})`).join('\n') : '- None.', '',
    '## Limits', '- Backtests use completed candles with no order-book or latency model; treat results as a filter, not a forecast.',
    '- SOL and SOPH are ranked here but the server scheduler only runs the XAUT agent; SOL and SOPH trade through the app.', '',
  ];
  fs.writeFileSync(path.join(OUT, 'report.md'), lines.join('\n'));
  console.log(lines.join('\n'));

  if (String(env.PUBLISH_RANKINGS).toLowerCase() === 'true') {
    if (!env.BACKEND_BASE_URL || !env.GOLD_SCHEDULER_TOKEN) { console.error('PUBLISH_RANKINGS needs BACKEND_BASE_URL and GOLD_SCHEDULER_TOKEN'); process.exit(1); }
    const response = await fetch(`${env.BACKEND_BASE_URL.replace(/\/+$/, '')}/api/strategy/rankings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gold-scheduler-token': env.GOLD_SCHEDULER_TOKEN },
      body: JSON.stringify({ periodDays: DAYS, eligible, benched }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!response?.ok || !body?.ok) { console.error(`Publishing the ranking failed (HTTP ${response?.status ?? 'none'}): ${body?.error ?? 'no response'}`); process.exit(1); }
    console.log(`Ranking published: ${body.eligible} eligible, ${body.benched} benched.`);
  }
}

main().catch((error) => { console.error('Weekend research failed:', error?.message || error); process.exit(1); });
