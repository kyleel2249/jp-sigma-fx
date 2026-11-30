import test from "node:test";
import assert from "node:assert/strict";
import { aggregatedDirection, aggregateCloses, flowLiteSignal } from "./orderflow-backtest.js";
import { runBacktest } from "./backtest.js";
import type { Bar } from "./ta.js";

/** Up-trending bars where aggressive buyers dominate, with periodic long-lower-wick rejection bars on heavy volume. */
function flowBars(n: number, withTaker = true, dir = 1): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const c = 100 + dir * (i * 0.05 + Math.sin(i / 5) * 0.4), rej = i % 9 === 0;
    const base: Bar = { time: i * 300_000, open: c - dir * 0.02, high: c + 0.2, low: rej && dir > 0 ? c - 1.0 : c - 0.2, close: c, volume: rej ? 220 : 100 };
    if (rej && dir < 0) base.high = c + 1.0;
    if (withTaker) base.takerBuy = dir > 0 ? (rej ? 140 : 66) : (rej ? 80 : 34);
    return base;
  });
}

test("aggregation groups bars so the newest group is complete", () => {
  const bars = flowBars(40);
  const a = aggregateCloses(bars, 39, 3, 5);
  assert.equal(a.length, 5);
  assert.equal(a[a.length - 1], bars[39]!.close);
  assert.equal(a[a.length - 2], bars[36]!.close);
});
test("aggregated trend direction", () => {
  assert.equal(aggregatedDirection(Array.from({ length: 40 }, (_, i) => 100 + i)), 1);
  assert.equal(aggregatedDirection(Array.from({ length: 40 }, (_, i) => 140 - i)), -1);
  assert.equal(aggregatedDirection(Array(40).fill(100)), 0);
  assert.equal(aggregatedDirection([1, 2, 3]), 0);
});
test("no signal without taker volume or enough history", () => {
  assert.equal(flowLiteSignal(flowBars(400, false), 350), null);
  assert.equal(flowLiteSignal(flowBars(400), 10), null);
});
test("signals have the right geometry and only look backwards", () => {
  const bars = flowBars(450);
  let found = 0;
  for (let i = 300; i < 440; i++) {
    const s = flowLiteSignal(bars, i);
    if (!s) continue;
    found++;
    const entry = bars[i]!.close;
    if (s.side === "BUY") assert.ok(s.stop < entry && s.target > entry && Math.abs((s.target - entry) / (entry - s.stop) - 2) < 1e-9);
    else assert.ok(s.stop > entry && s.target < entry);
    const altered = bars.map((b, k) => (k > i ? { ...b, close: 1, high: 1, low: 1, open: 1 } : b));
    assert.deepEqual(flowLiteSignal(altered, i), s, "future bars must not change the signal at i");
  }
  assert.ok(found > 0, "the synthetic series should produce at least one signal");
});
test("a down-trending, seller-dominated series produces SELL signals", () => {
  const bars = flowBars(450, true, -1);
  const sides = new Set<string>();
  for (let i = 300; i < 440; i++) { const s = flowLiteSignal(bars, i); if (s) sides.add(s.side); }
  assert.deepEqual([...sides], ["SELL"]);
});
test("backtest runs end to end, is deterministic and states what it cannot test", () => {
  const bars = flowBars(450);
  const a = runBacktest(bars, { strategy: "order_flow_lite" }), b = runBacktest(bars, { strategy: "order_flow_lite" });
  assert.deepEqual(a, b);
  assert.ok(a.trades > 0, "trades " + a.trades);
  assert.equal(a.equityCurve.length, a.trades + 1);
  assert.ok(a.notes.some((n) => /historical depth/.test(n)));
  assert.ok(a.maxDrawdownPct >= 0 && a.exposurePct > 0);
});
test("bitget-style candles (no taker volume) yield no trades and an explicit note", () => {
  const r = runBacktest(flowBars(450, false), { strategy: "order_flow_lite" });
  assert.equal(r.trades, 0);
  assert.ok(r.notes.some((n) => /taker-buy/.test(n)));
});
test("other strategies carry no notes", () => {
  assert.deepEqual(runBacktest(flowBars(450), { strategy: "trend" }).notes, []);
});
