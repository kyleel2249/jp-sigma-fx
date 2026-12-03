/**
 * Gold breakout/retest signal engine.
 *
 * Pure deterministic analysis over chronologically ordered, completed OHLCV candles.
 * It deliberately does not place orders. Execution must still pass through the existing
 * authenticated order router, contract checks, exposure checks and idempotency controls.
 */
export const GOLD_AGENTS = Object.freeze([
  { id: 'gold-xauusd', symbol: 'XAUUSD', display: 'Gold / USD' },
  { id: 'gold-xautusdt', symbol: 'XAUTUSDT', display: 'Tether Gold / USDT' },
  { id: 'gold-xauaud', symbol: 'XAUAUD', display: 'Gold / AUD' },
  { id: 'gold-xaueur', symbol: 'XAUEUR', display: 'Gold / EUR' },
  { id: 'gold-xaujpy', symbol: 'XAUJPY', display: 'Gold / JPY' },
]);

export const GOLD_STRATEGY_DEFAULTS = Object.freeze({
  entryInterval: '15m',
  trendInterval: '1h',
  zoneLookback: 20,
  impulseLookback: 8,
  atrPeriod: 14,
  emaFast: 50,
  emaSlow: 200,
  minImpulseAtr: 1.25,
  maxZoneAtr: 2.5,
  breakoutBufferAtr: 0.05,
  minBreakoutBodyRatio: 0.55,
  maxRetestPenetration: 0.35,
  retestToleranceAtr: 0.25,
  rejectionWickBodyRatio: 1.2,
  minRewardRisk: 1.5,
  stopBufferAtr: 0.2,
});

const finite = (n) => Number.isFinite(Number(n));
const median = (values) => {
  if (!values.length) return 0;
  const a = [...values].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

function validCandles(candles) {
  if (!Array.isArray(candles)) return false;
  let previous = 0;
  return candles.every((c) => {
    const ok = c && ['t', 'o', 'h', 'l', 'c', 'v'].every((k) => finite(c[k])) &&
      c.t > previous && c.o > 0 && c.h >= Math.max(c.o, c.c, c.l) &&
      c.l <= Math.min(c.o, c.c, c.h) && c.v >= 0;
    if (ok) previous = c.t;
    return ok;
  });
}
function ema(values, period) {
  if (values.length < period) return null;
  const alpha = 2 / (period + 1);
  let value = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (const x of values.slice(period)) value = x * alpha + value * (1 - alpha);
  return value;
}
function atr(candles, period) {
  if (candles.length < period + 1) return null;
  const ranges = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    ranges.push(Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)));
  }
  const tail = ranges.slice(-period);
  return tail.reduce((a, b) => a + b, 0) / tail.length;
}
function candleShape(c) {
  const range = Math.max(c.h - c.l, Number.EPSILON);
  const body = Math.abs(c.c - c.o);
  return {
    range, body, bodyRatio: body / range,
    upperWick: c.h - Math.max(c.o, c.c),
    lowerWick: Math.min(c.o, c.c) - c.l,
  };
}
function trendDirection(candles, cfg) {
  const closes = candles.map((c) => c.c);
  const fast = ema(closes, cfg.emaFast), slow = ema(closes, cfg.emaSlow);
  if (fast === null || slow === null) return { direction: 'UNKNOWN', fast, slow, reason: 'insufficient_1h_history' };
  const last = candles[candles.length - 1].c;
  const direction = last > fast && fast > slow ? 'LONG'
    : last < fast && fast < slow ? 'SHORT' : 'NEUTRAL';
  return { direction, fast, slow, reason: direction === 'NEUTRAL' ? 'hourly_trend_not_aligned' : 'hourly_ema_alignment' };
}
function rangeZone(candles, cfg, volatility) {
  const sample = candles.slice(-(cfg.zoneLookback + 1), -1);
  if (sample.length < cfg.zoneLookback) return null;
  const high = Math.max(...sample.map((c) => c.h));
  const low = Math.min(...sample.map((c) => c.l));
  if (!(high > low) || high - low > volatility * cfg.maxZoneAtr) return null;
  return { low, high, width: high - low, samples: sample.length };
}
function strongImpulse(candles, cfg, volatility, direction) {
  const sample = candles.slice(-(cfg.impulseLookback + 1), -1);
  if (sample.length < cfg.impulseLookback) return false;
  const first = sample[0].o, last = sample[sample.length - 1].c;
  const move = direction === 'LONG' ? last - first : first - last;
  return move >= volatility * cfg.minImpulseAtr;
}

/**
 * @param {{symbol:string, candles15m:Array, candles1h:Array, state?:object, config?:object}} input
 * State is caller-persisted between scans to preserve breakout -> retest progression.
 */
export function evaluateGoldBreakoutRetest(input) {
  const cfg = { ...GOLD_STRATEGY_DEFAULTS, ...(input?.config || {}) };
  const reject = (reason, extra = {}) => ({ ok: true, symbol: input?.symbol || null, decision: 'NO_TRADE', reason, ...extra });
  const m15 = input?.candles15m, h1 = input?.candles1h;
  if (!validCandles(m15) || !validCandles(h1)) return reject('invalid_or_unsorted_candles');
  if (m15.length < Math.max(cfg.zoneLookback + 2, cfg.atrPeriod + 2) || h1.length < cfg.emaSlow + 1) {
    return reject('insufficient_history');
  }
  const trend = trendDirection(h1, cfg);
  if (trend.direction === 'UNKNOWN' || trend.direction === 'NEUTRAL') return reject(trend.reason, { trend });
  const volatility = atr(m15.slice(0, -1), cfg.atrPeriod);
  if (!(volatility > 0)) return reject('atr_unavailable', { trend });
  const last = m15[m15.length - 1];
  const shape = candleShape(last);
  const zone = rangeZone(m15.slice(0, -1), cfg, volatility);
  if (!zone) return reject('no_valid_consolidation_zone', { trend, atr: volatility });
  const state = input.state && typeof input.state === 'object' ? input.state : {};
  const buffer = volatility * cfg.breakoutBufferAtr;
  const longBreak = trend.direction === 'LONG' && strongImpulse(m15.slice(0, -1), cfg, volatility, 'LONG') &&
    last.c > zone.high + buffer && last.c > last.o && shape.bodyRatio >= cfg.minBreakoutBodyRatio;
  const shortBreak = trend.direction === 'SHORT' && strongImpulse(m15.slice(0, -1), cfg, volatility, 'SHORT') &&
    last.c < zone.low - buffer && last.c < last.o && shape.bodyRatio >= cfg.minBreakoutBodyRatio;
  if (longBreak || shortBreak) {
    const direction = longBreak ? 'LONG' : 'SHORT';
    return {
      ok: true, symbol: input.symbol, decision: 'WAIT_RETEST', direction,
      reason: 'confirmed_15m_close_outside_zone_wait_for_retest',
      state: { phase: 'WAIT_RETEST', direction, zone, breakoutAt: last.t, breakoutClose: last.c },
      trend, atr: volatility, zone,
    };
  }
  if (state.phase !== 'WAIT_RETEST' || !['LONG', 'SHORT'].includes(state.direction) || !state.zone) {
    return reject('no_confirmed_breakout', { trend, atr: volatility, zone });
  }
  const direction = state.direction;
  if (trend.direction !== direction) return reject('trend_filter_no_longer_aligned', { trend, zone: state.zone });
  const z = state.zone;
  const depth = direction === 'LONG'
    ? (z.high - last.l) / Math.max(z.width, volatility * 0.01)
    : (last.h - z.low) / Math.max(z.width, volatility * 0.01);
  if (depth > cfg.maxRetestPenetration) {
    return reject('retest_penetrated_too_deep_into_original_range', {
      trend, zone: z, penetration: depth, state: { phase: 'INVALIDATED', direction, zone: z },
    });
  }
  const touched = direction === 'LONG'
    ? last.l <= z.high + volatility * cfg.retestToleranceAtr
    : last.h >= z.low - volatility * cfg.retestToleranceAtr;
  if (!touched) return reject('waiting_for_zone_retest', { trend, zone: z, state });
  const rejection = direction === 'LONG'
    ? last.c > last.o && last.c > z.high && shape.lowerWick >= shape.body * cfg.rejectionWickBodyRatio
    : last.c < last.o && last.c < z.low && shape.upperWick >= shape.body * cfg.rejectionWickBodyRatio;
  if (!rejection) return reject('retest_seen_waiting_for_rejection_confirmation', { trend, zone: z, state });
  const entry = last.c;
  const stop = direction === 'LONG' ? Math.min(last.l, z.high) - volatility * cfg.stopBufferAtr
    : Math.max(last.h, z.low) + volatility * cfg.stopBufferAtr;
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return reject('invalid_structural_stop', { trend, zone: z });
  const target = direction === 'LONG' ? entry + risk * cfg.minRewardRisk : entry - risk * cfg.minRewardRisk;
  return {
    ok: true, symbol: input.symbol, decision: direction === 'LONG' ? 'BUY' : 'SELL', direction,
    reason: 'breakout_retest_rejection_confirmed',
    entry, stopLoss: stop, takeProfit: target, rewardRisk: cfg.minRewardRisk,
    trend, atr: volatility, zone: z,
    state: { phase: 'CONSUMED', direction, zone: z, signalAt: last.t },
  };
}
