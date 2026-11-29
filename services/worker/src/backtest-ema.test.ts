import test from "node:test";
import assert from "node:assert/strict";
import { ema, emaCrossSignal, runBacktest, type Bar } from "./backtest.js";

const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({ time: i * 60_000, open: o, high: h, low: l, close: c });
/** Down-trend, then up-trend, then down again: guarantees BUY and SELL crosses. */
const wave = (n: number): Bar[] => Array.from({ length: n }, (_, i) => {
  const c = 100 + 12 * Math.sin(i / 14);
  return bar(i, c - 0.2, c + 0.6, c - 0.6, c);
});

test("ema seeds with the SMA and has warm-up nulls", () => {
  const e = ema([10, 11, 12, 13, 14, 15], 3);
  assert.deepEqual(e.slice(0, 2), [null, null]);
  assert.equal(e[2], 11);
  assert.equal(e[3], 12); assert.equal(e[5], 14);
  assert.deepEqual(ema([1, 2], 5), [null, null]);
  assert.deepEqual(ema([1, 2, 3], 0), [null, null, null]);
});
test("cross signal fires only on the crossing bar", () => {
  const fast = [null, 1, 2, 3, 3], slow = [null, 2, 2.5, 2.5, 2.5];
  assert.equal(emaCrossSignal(fast, slow, 3), "BUY");
  assert.equal(emaCrossSignal(fast, slow, 4), null);
  assert.equal(emaCrossSignal(slow, fast, 3), "SELL");
  assert.equal(emaCrossSignal(fast, slow, 1), null, "needs a previous value");
});
test("ema_cross trades both directions and is internally consistent", () => {
  const r = runBacktest(wave(400), { strategy: "ema_cross", emaFast: 5, emaSlow: 13, stopLossPct: 1, takeProfitPct: 2 });
  assert.ok(r.trades >= 4, "trades: " + r.trades);
  assert.ok(r.recent.some((t) => t.side === "BUY") && r.recent.some((t) => t.side === "SELL"));
  assert.equal(r.equityCurve.length, r.trades + 1);
  assert.ok(Math.abs(r.endEquity - r.equityCurve[r.trades]!) < 1e-9);
  assert.deepEqual(r.params, { emaFast: 5, emaSlow: 13, stopLossPct: 1, takeProfitPct: 2 });
  assert.ok(r.exposurePct > 0 && r.exposurePct <= 100);
  assert.ok(r.longestLosingStreak >= 0 && r.longestLosingStreak <= r.trades);
});
test("ema_cross enters at the next bar open and never looks ahead", () => {
  const bars = wave(400);
  const full = runBacktest(bars, { strategy: "ema_cross", emaFast: 5, emaSlow: 13 });
  const t = full.recent[0]!;
  const entryBar = bars.find((b) => b.time === t.entryTime)!;
  assert.ok(Math.abs(t.entry - entryBar.open * (t.side === "BUY" ? 1.0001 : 0.9999)) < 1e-9);
  // Corrupt everything after the first trade's exit bar: the first trade must be unchanged.
  const cut = bars.findIndex((b) => b.time === t.exitTime) + 1;
  const altered = bars.map((b, i) => (i > cut ? bar(i, 1, 1, 1, 1) : b));
  const again = runBacktest(altered, { strategy: "ema_cross", emaFast: 5, emaSlow: 13 });
  assert.equal(again.recent[0]!.entry, t.entry);
  assert.equal(again.recent[0]!.exit, t.exit);
});
test("stop-loss and take-profit percentages bound each trade's outcome", () => {
  const r = runBacktest(wave(400), { strategy: "ema_cross", emaFast: 5, emaSlow: 13, stopLossPct: 0.5, takeProfitPct: 1, feeBps: 0, slippageBps: 0 });
  for (const t of r.recent) {
    if (t.reason === "STOP") assert.ok(t.r <= -0.99 && t.r >= -1.01, "stop R " + t.r);
    if (t.reason === "TARGET") assert.ok(t.r >= 1.9 && t.r <= 2.1, "target R " + t.r);
  }
});
test("mark-to-market drawdown is at least the closed-trade drawdown", () => {
  const r = runBacktest(wave(400), { strategy: "ema_cross", emaFast: 5, emaSlow: 13 });
  let top = r.startEquity, closedDd = 0;
  for (const e of r.equityCurve) { top = Math.max(top, e); closedDd = Math.max(closedDd, (top - e) / top); }
  assert.ok(r.maxDrawdownPct + 1e-9 >= closedDd * 100);
});
test("no trades without a cross", () => {
  const flat = Array.from({ length: 200 }, (_, i) => bar(i, 100, 100.1, 99.9, 100));
  assert.equal(runBacktest(flat, { strategy: "ema_cross" }).trades, 0);
});
