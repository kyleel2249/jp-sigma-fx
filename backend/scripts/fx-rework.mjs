#!/usr/bin/env node
// Rework study for the EURUSDUSDT and GBPUSDUSDT break-and-retest strategy. Research only: public Bitget candles,
// no credentials, no orders, nothing published, no live setting changed.
// Method: settings are chosen on the first 60% of the period using EUR and GBP trades pooled (a larger sample), then the
// chosen setting and the unchanged live defaults are each judged once on the final 40%, per symbol and pooled.
import fs from 'node:fs';
import path from 'node:path';
import { evaluateFxBreakRetest } from '../functions/_lib/fx-break-retest.js';
import { normalizeBitgetKlines } from '../functions/_lib/exchanges.js';
import { M15, H1, SIM_DEFAULTS, simulateTrades, dataQuality, stats } from '../functions/_lib/backtest-engine.js';
import { PROFILES, costFactor, scaleCosts } from '../functions/_lib/research-lab.js';
import { buildReworkGrid, selectInSample, holdoutVerdict, splitTime } from '../functions/_lib/fx-rework.js';

const env = process.env;
const BASE = 'https://api.bitget.com';
const DAYS = Number(env.RESEARCH_DAYS || 180);
const OUT = env.REWORK_OUT || 'fx-rework';
const SYMBOLS = (env.RESEARCH_SYMBOLS || 'EURUSDUSDT,GBPUSDUSDT').split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9]{2,16}USDT$/.test(s));
const COSTS = { feePctPerSide: SIM_DEFAULTS.feePctPerSide, slippagePctPerSide: SIM_DEFAULTS.slippagePctPerSide };
const profile = PROFILES.live; // the cautious fill model: next bar open, slippage x1.5
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 3) {
  for (let a = 1; a <= tries; a++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      const p = await r.json().catch(() => null);
      if (r.ok && p?.code === '00000') return p;
    } catch { /* retried */ }
    await sleep(400 * a);
  }
  return null;
}
async function fetchHistory(symbol, granularity, days, warmup) {
  const step = granularity === '15m' ? M15 : H1;
  const since = Date.now() - days * 86_400_000 - warmup * step;
  const bars = new Map();
  let end = Date.now();
  for (let page = 0; page < 200; page++) {
    const p = await getJson(`${BASE}/api/v2/mix/market/history-candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=${granularity}&endTime=${end}&limit=200`);
    const batch = p ? normalizeBitgetKlines(p) : null;
    if (!batch?.length) break;
    for (const b of batch) bars.set(b.t, b);
    const oldest = Math.min(...batch.map((b) => b.t));
    if (oldest <= since || oldest >= end) break;
    end = oldest - 1;
    await sleep(120);
  }
  return [...bars.values()].sort((a, b) => a.t - b.t).filter((b) => b.t + step <= Date.now());
}

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const day = (t) => new Date(t).toISOString().slice(0, 10);

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const grid = buildReworkGrid();
  const data = new Map();
  const notes = [];
  for (const symbol of SYMBOLS) {
    const [m15, h1] = await Promise.all([fetchHistory(symbol, '15m', DAYS, 260), fetchHistory(symbol, '1H', DAYS, 220)]);
    if (m15.length < 3000 || h1.length < 400) { notes.push(`${symbol}: insufficient history (${m15.length} x 15m); not tested`); continue; }
    data.set(symbol, { m15, h1 });
    const q = dataQuality(m15, M15);
    notes.push(`${symbol}: ${m15.length} x 15m bars, ${day(m15[0].t)} to ${day(m15.at(-1).t)}; missing ${(q.missingShare * 100).toFixed(1)}%`);
  }
  if (!data.size) { console.error('No usable history.\n' + notes.join('\n')); process.exit(1); }
  const startT = Math.max(...[...data.values()].map((d) => d.m15[0].t));
  const endT = Math.min(...[...data.values()].map((d) => d.m15.at(-1).t));
  const cut = splitTime(startT, endT, 0.6);

  // All trades per setting and symbol, once, with the cautious fill model.
  const factor = costFactor(profile, COSTS);
  const trades = new Map();
  for (const cfg of grid) for (const [symbol, d] of data) {
    const raw = simulateTrades({ symbol, m15: d.m15, h1: d.h1, config: cfg.config, evaluator: evaluateFxBreakRetest,
      options: { ...COSTS, maxHoldBars: SIM_DEFAULTS.maxHoldBars, entryModel: profile.entryModel } });
    trades.set(`${cfg.id}|${symbol}`, scaleCosts(raw, factor).filter((t) => t.t >= startT && t.t <= endT));
  }
  const of = (cfg, symbol) => trades.get(`${cfg.id}|${symbol}`) || [];
  const pooled = (cfg, from, to) => [...data.keys()].flatMap((s) => of(cfg, s)).filter((t) => t.t >= from && t.t < to).sort((a, b) => a.t - b.t);

  const rows = grid.map((cfg) => ({ id: cfg.id, config: cfg.config, base: cfg.base, trades: pooled(cfg, startT, cut) }));
  const chosen = selectInSample(rows);
  const base = grid.find((g) => g.base);
  const report = [];
  const judge = (label, cfg) => {
    const out = { label, id: cfg.id, config: cfg.config, pooled: holdoutVerdict(pooled(cfg, cut, endT + 1)), bySymbol: {} };
    for (const s of data.keys()) out.bySymbol[s] = holdoutVerdict(of(cfg, s).filter((t) => t.t >= cut));
    report.push(out);
  };
  judge('live defaults', base);
  if (chosen) judge('selected in-sample', grid.find((g) => g.id === chosen.id));

  const row = (r, who, v) => `| ${r.label} | ${who} | ${v.trades} | ${f(v.s1.winRate * 100, 0)}% | ${f(v.s1.profitFactor)} | ${f(v.s1.expectancyR)} | ${f(v.s2.expectancyR)} | ${v.interval ? f(v.interval.lower) : 'n/a'} | ${v.verdict}${v.reasons.length ? ` (${v.reasons.join(', ')})` : ''} |`;
  const scored = rows.map((r) => ({ id: r.id, n: r.trades.length, e1: stats(r.trades).expectancyR, e2: stats(r.trades, 2).expectancyR })).filter((r) => r.n > 0);
  const inSampleTop = [...scored].sort((a, b) => b.e2 - a.e2).slice(0, 5);
  const mostActive = [...scored].sort((a, b) => b.n - a.n).slice(0, 5);
  const lines = [
    `# EURUSDUSDT / GBPUSDUSDT rework study ${new Date().toISOString().slice(0, 10)}`, '',
    'Research only: public Bitget candles, no credentials, no orders, no live setting changed. Cautious fill model (next bar open, slippage x1.5, 0.06% fee per side).', '',
    '## Data', ...notes.map((n) => `- ${n}`), `- Common period ${day(startT)} to ${day(endT)}; settings chosen on ${day(startT)} to ${day(cut)}, judged once on ${day(cut)} to ${day(endT)}. ${grid.length} settings tried.`, '',
    '## In-sample selection (pooled EUR + GBP)',
    `- Live defaults: ${rows.find((r) => r.base).trades.length} trades in the selection period.`,
    chosen ? `- Selected: \`${chosen.id}\` (${chosen.s2.trades} trades, expectancy ${f(chosen.s1.expectancyR)}R, ${f(chosen.s2.expectancyR)}R at double costs).` : '- Nothing met the selection rule (20 pooled trades, positive at double costs). No rework candidate exists.',
    `- Settings that produced any in-sample trade: ${scored.length} of ${rows.length}.`,
    '', 'Best five trading settings in-sample by double-cost expectancy (context only; the selection rule decides):',
    ...inSampleTop.map((t) => `- \`${t.id}\`: ${t.n} trades, ${f(t.e1)}R, ${f(t.e2)}R at double costs`),
    '', 'Five most active settings in-sample:',
    ...mostActive.map((t) => `- \`${t.id}\`: ${t.n} trades, ${f(t.e1)}R, ${f(t.e2)}R at double costs`),
    '', '## Untouched holdout (R multiples; interval low = 80% bootstrap lower bound)', '',
    '| Setting | Scope | Trades | Win rate | PF | Exp R | Exp R @2x | Interval low | Verdict |', '|---|---|---|---|---|---|---|---|---|',
    ...report.flatMap((r) => [row(r, 'EUR+GBP', r.pooled), ...Object.entries(r.bySymbol).map(([s, v]) => row(r, s, v))]),
    '', '## Limits',
    '- About three months of public history; this is a screening result, not proof. A pass would still need a Demo forward test.',
    `- ${grid.length} settings were tried, but only one was carried to the holdout, chosen without seeing it.`, '',
  ];
  fs.writeFileSync(path.join(OUT, 'report.md'), lines.join('\n'));
  fs.writeFileSync(path.join(OUT, 'rework.json'), JSON.stringify({ startT, cut, endT, chosen: chosen ? { id: chosen.id, config: chosen.config } : null, report }, null, 2));
  console.log(lines.join('\n'));
}
main().catch((e) => { console.error('fx-rework failed:', e?.message || e); process.exit(1); });
