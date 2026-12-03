import test from 'node:test';
import assert from 'node:assert/strict';
import { GOLD_AGENTS, evaluateGoldBreakoutRetest } from '../functions/_lib/gold-breakout-retest.js';

const candles = (n, interval, fn) => Array.from({ length: n }, (_, i) => {
  const c = fn(i);
  return { t: (i + 1) * interval, o: c.o, h: c.h, l: c.l, c: c.c, v: 100 };
});
const hourlyUp = candles(230, 3600000, i => {
  const p = 1800 + i * 0.5;
  return { o: p - 0.2, h: p + 0.5, l: p - 0.5, c: p + 0.3 };
});
const config = { zoneLookback: 5, impulseLookback: 3, atrPeriod: 5, emaFast: 5, emaSlow: 10,
  minImpulseAtr: 0.5, maxZoneAtr: 8, breakoutBufferAtr: 0.01, minBreakoutBodyRatio: 0.4,
  maxRetestPenetration: 0.35, retestToleranceAtr: 0.5, rejectionWickBodyRatio: 1, minRewardRisk: 1.5 };

test('five specialised Gold agents are registered', () => {
  assert.deepEqual(GOLD_AGENTS.map(x => x.symbol), ['XAUUSD', 'XAUTUSDT', 'XAUAUD', 'XAUEUR', 'XAUJPY']);
});

test('wick beyond a zone without a close beyond it is not a breakout', () => {
  const base = candles(30, 900000, i => {
    const p = 100 + Math.max(0, i - 10) * 0.4;
    return { o: p, h: p + 0.2, l: p - 0.2, c: p + 0.1 };
  });
  base[base.length - 1] = { ...base.at(-1), h: 999, c: base.at(-1).o + 0.01 };
  const r = evaluateGoldBreakoutRetest({ symbol: 'XAUTUSDT', candles15m: base, candles1h: hourlyUp, config });
  assert.equal(r.decision, 'NO_TRADE');
  assert.equal(r.reason, 'no_confirmed_breakout');
});

test('malformed candles fail closed', () => {
  const r = evaluateGoldBreakoutRetest({ symbol: 'XAUUSD', candles15m: [{ t: 1, o: 1, h: 0, l: 2, c: 1, v: 0 }], candles1h: hourlyUp });
  assert.equal(r.decision, 'NO_TRADE');
  assert.equal(r.reason, 'invalid_or_unsorted_candles');
});

test('insufficient 1h data fails closed', () => {
  const m15 = candles(40, 900000, i => ({ o: 100+i, h: 102+i, l: 99+i, c: 101+i }));
  const r = evaluateGoldBreakoutRetest({ symbol: 'XAUUSD', candles15m: m15, candles1h: hourlyUp.slice(0, 30), config: { ...config, emaSlow: 200 } });
  assert.equal(r.reason, 'insufficient_history');
});
