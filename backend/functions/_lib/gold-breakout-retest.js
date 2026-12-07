/**
 * Gold breakout/retest signal engine.
 *
 * Matches app/src/main/java/com/scalper/bot/trading/GoldBreakoutRetest.kt. The recent bars are replayed on every call,
 * so a missed scheduler run cannot lose the breakout -> retest progression.
 *
 * Pure deterministic analysis over chronologically ordered, completed OHLCV candles.
 * It deliberately does not place orders. Execution must still pass through the existing
 * authenticated order router, contract checks, exposure checks and idempotency controls.
 */
// Data dependency audit. Bitget lists exactly one gold contract, XAUTUSDT (Tether Gold). It is the only symbol ever requested
// from Bitget for Gold, and the only contract any Gold agent orders. Spot gold and the currency rates the cross agents need
// are NOT on Bitget; they come from the validated provider chain in fx-feed.js.
//
//   agent         signal series                          order contract   Bitget symbols   external rates
//   gold-xautusdt Bitget XAUTUSDT                        XAUTUSDT         XAUTUSDT         none
//   gold-xauusd   spot XAU/USD (provider chain)          XAUTUSDT         XAUTUSDT         XAUUSD
//   gold-xauaud   XAUTUSDT / AUDUSD                      XAUTUSDT (proxy) XAUTUSDT         AUDUSD
//   gold-xaueur   XAUTUSDT / EURUSD                      XAUTUSDT (proxy) XAUTUSDT         EURUSD
//   gold-xaujpy   XAUTUSDT * USDJPY                      XAUTUSDT (proxy) XAUTUSDT         USDJPY
// Live trades Tether Gold only; the other agents run in Demo (signals only for the cross agents).
export const GOLD_AGENTS = Object.freeze([
  { id: 'gold-xautusdt', symbol: 'XAUTUSDT', contract: 'XAUTUSDT', display: 'Tether Gold / USDT', source: { type: 'bitget' }, orders: true },
]);

export const DEMO_GOLD_AGENTS = Object.freeze([
  ...GOLD_AGENTS,
  { id: 'gold-xauusd', symbol: 'XAUUSD', contract: 'XAUTUSDT', display: 'Spot gold / USD', source: { type: 'fx', pair: 'XAUUSD' }, orders: true },
  { id: 'gold-xauaud', symbol: 'XAUAUD', contract: 'XAUTUSDT', display: 'Gold / AUD', source: { type: 'cross', pair: 'AUDUSD', op: 'divide' }, orders: false },
  { id: 'gold-xaueur', symbol: 'XAUEUR', contract: 'XAUTUSDT', display: 'Gold / EUR', source: { type: 'cross', pair: 'EURUSD', op: 'divide' }, orders: false },
  { id: 'gold-xaujpy', symbol: 'XAUJPY', contract: 'XAUTUSDT', display: 'Gold / JPY', source: { type: 'cross', pair: 'USDJPY', op: 'multiply' }, orders: false },
]);

/** Every external symbol a Gold agent needs, for audits and health. Bitget symbols are always XAUTUSDT only. */
export const goldDependencies = (agent) => ({
  bitget: ['XAUTUSDT'],
  fx: agent.source?.type === 'bitget' ? [] : [agent.source?.pair].filter(Boolean),
});

/**
 * Cross-rate series: gold (USD) combined with an FX series on identical bar times. Bars without a matching FX bar are
 * dropped, never interpolated. Matches GoldBreakoutRetest.cross in the app.
 */
export function crossSeries(gold, fx, op) {
  const byTime = new Map(fx.map((b) => [b.t, b]));
  const mix = (a, b) => (op === 'divide' ? a / b : a * b);
  const out = [];
  for (const g of gold) {
    const f = byTime.get(g.t);
    if (!f || !(f.o > 0) || !(f.c > 0)) continue;
    const o = mix(g.o, f.o), c = mix(g.c, f.c), mid = (f.o + f.c) / 2;
    out.push({ t: g.t, o, h: Math.max(o, c, mix(g.h, mid)), l: Math.min(o, c, mix(g.l, mid)), c, v: g.v });
  }
  return out;
}

export const GOLD_STRATEGY_DEFAULTS = Object.freeze({
  zoneLookback: 12,
  impulseLookback: 12,
  atrPeriod: 14,
  emaFast: 50,
  emaSlow: 200,
  minImpulseAtr: 2.0,
  maxZoneAtr: 3.0,
  breakoutBufferAtr: 0.1,
  minBreakoutBodyRatio: 0.5,
  maxRetestPenetration: 0.35,
  retestToleranceAtr: 0.25,
  minRejectionWick: 0.35,
  maxWaitBars: 24,
  minRewardRisk: 2.0,
  stopBufferAtr: 0.2,
  replayBars: 120,
});

const M15 = 900_000;
const H1 = 3_600_000;

function validCandles(candles) {
  if (!Array.isArray(candles)) return false;
  let previous = -1;
  return candles.every((c) => {
    const ok = c && ['t', 'o', 'h', 'l', 'c', 'v'].every((k) => Number.isFinite(Number(c[k]))) &&
      c.t > previous && c.o > 0 && c.h >= Math.max(c.o, c.c, c.l) &&
      c.l <= Math.min(c.o, c.c, c.h) && c.v >= 0;
    if (ok) previous = c.t;
    return ok;
  });
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(NaN);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = e;
  const a = 2 / (period + 1);
  for (let k = period; k < values.length; k++) { e = values[k] * a + e * (1 - a); out[k] = e; }
  return out;
}

/** Mean true range of the `period` bars before bar i. */
function atrBefore(s, i, period) {
  let sum = 0;
  for (let k = i - period; k < i; k++) {
    sum += Math.max(s[k].h - s[k].l, Math.abs(s[k].h - s[k - 1].c), Math.abs(s[k].l - s[k - 1].c));
  }
  return sum / period;
}

/** Impulse, then consolidation, then a candle that CLOSES beyond the zone with a real body. Wicks never count. */
function breakoutAt(s, i, trend, cfg) {
  if (!trend) return null;
  const atr = atrBefore(s, i, cfg.atrPeriod);
  if (!(atr > 0)) return null;
  const start = i - cfg.zoneLookback;
  const zoneBars = s.slice(start, i);
  const high = Math.max(...zoneBars.map((c) => c.h));
  const low = Math.min(...zoneBars.map((c) => c.l));
  if (!(high > low) || high - low > atr * cfg.maxZoneAtr) return null;
  const move = (s[start - 1].c - s[start - cfg.impulseLookback].o) * trend;
  if (move < atr * cfg.minImpulseAtr) return null;
  const bar = s[i];
  const range = Math.max(bar.h - bar.l, 1e-12);
  if ((bar.c - bar.o) * trend <= 0 || Math.abs(bar.c - bar.o) / range < cfg.minBreakoutBodyRatio) return null;
  const edge = trend > 0 ? high : low;
  if ((bar.c - edge) * trend <= atr * cfg.breakoutBufferAtr) return null;
  return { dir: trend, zone: { low, high, width: high - low }, atr, bar: i };
}

/** A candle in the breakout direction, closing outside the zone, with a rejection wick or engulfing the prior body. */
function rejects(s, i, d, edge, cfg) {
  const { o, h, l, c } = s[i];
  if ((c - o) * d <= 0 || (c - edge) * d <= 0) return false;
  const range = Math.max(h - l, 1e-12);
  const wick = d > 0 ? Math.min(o, c) - l : h - Math.max(o, c);
  const prev = s[i - 1];
  const engulfs = (prev.c - prev.o) * d < 0 && (c - prev.o) * d >= 0 && (o - prev.c) * d <= 0;
  return wick / range >= cfg.minRejectionWick || engulfs;
}

/** @param {{symbol:string, candles15m:Array, candles1h:Array, config?:object}} input completed candles only */
export function evaluateGoldBreakoutRetest(input) {
  const cfg = { ...GOLD_STRATEGY_DEFAULTS, ...(input?.config || {}) };
  const symbol = input?.symbol || null;
  const reject = (reason, extra = {}) => ({ ok: true, symbol, decision: 'NO_TRADE', reason, ...extra });
  const m15 = input?.candles15m, h1 = input?.candles1h;
  if (!validCandles(m15) || !validCandles(h1)) return reject('invalid_or_unsorted_candles');
  const n = m15.length;
  const first = Math.max(cfg.zoneLookback + cfg.impulseLookback, cfg.atrPeriod + 1);
  if (n <= first || h1.length <= cfg.emaSlow) return reject('insufficient_history');

  const closes = h1.map((c) => c.c);
  const fast = emaSeries(closes, cfg.emaFast), slow = emaSeries(closes, cfg.emaSlow);
  let hour = -1;
  const trendAt = (i) => {
    // Only hourly candles that had closed when 15m bar i closed: no look-ahead.
    const closeT = m15[i].t + M15;
    while (hour + 1 < h1.length && h1[hour + 1].t + H1 <= closeT) hour++;
    if (hour < cfg.emaSlow - 1) return 0;
    const c = h1[hour].c;
    if (c > fast[hour] && fast[hour] > slow[hour]) return 1;
    if (c < fast[hour] && fast[hour] < slow[hour]) return -1;
    return 0;
  };

  let setup = null;
  let note = 'no_confirmed_breakout';
  for (let i = Math.max(first, n - cfg.replayBars); i < n; i++) {
    const trend = trendAt(i);
    if (!setup) {
      setup = breakoutAt(m15, i, trend, cfg);
      note = setup ? 'confirmed_15m_close_outside_zone_wait_for_retest'
        : trend === 0 ? 'hourly_trend_not_aligned' : 'no_confirmed_breakout';
      continue;
    }
    const { dir: d, zone, atr, bar } = setup;
    const edge = d > 0 ? zone.high : zone.low;
    const extreme = d > 0 ? m15[i].l : m15[i].h;
    const depth = (edge - extreme) * d / Math.max(zone.width, atr * 0.01);
    if (trend !== d) { setup = null; note = 'trend_filter_no_longer_aligned'; }
    else if (depth > cfg.maxRetestPenetration) { setup = null; note = 'retest_penetrated_too_deep_into_original_range'; }
    else if (i - bar > cfg.maxWaitBars) { setup = null; note = 'retest_window_expired'; }
    else if ((extreme - edge) * d > atr * cfg.retestToleranceAtr) note = 'waiting_for_zone_retest';
    else if (!rejects(m15, i, d, edge, cfg)) note = 'retest_seen_waiting_for_rejection_confirmation';
    else {
      setup = null;
      note = 'breakout_retest_rejection_confirmed';
      if (i !== n - 1) { note = 'last_setup_already_triggered'; continue; }
      const entry = m15[i].c;
      const anchor = d > 0 ? Math.min(m15[i].l, edge) : Math.max(m15[i].h, edge);
      const stop = anchor - d * atr * cfg.stopBufferAtr;
      const risk = (entry - stop) * d;
      if (!(risk > 0)) return reject('invalid_structural_stop', { zone, atr });
      const direction = d > 0 ? 'LONG' : 'SHORT';
      return {
        ok: true, symbol, decision: d > 0 ? 'BUY' : 'SELL', direction, reason: note,
        entry, stopLoss: stop, takeProfit: entry + d * risk * cfg.minRewardRisk,
        rewardRisk: cfg.minRewardRisk, atr, zone,
        state: { phase: 'CONSUMED', direction, zone, signalAt: m15[i].t },
      };
    }
  }
  if (setup) {
    const direction = setup.dir > 0 ? 'LONG' : 'SHORT';
    return {
      ok: true, symbol, decision: 'WAIT_RETEST', direction, reason: note, atr: setup.atr, zone: setup.zone,
      state: { phase: 'WAIT_RETEST', direction, zone: setup.zone, breakoutAt: m15[setup.bar].t },
    };
  }
  return reject(note, { state: { phase: 'SCANNING' } });
}
