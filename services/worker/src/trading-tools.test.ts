import test from "node:test";
import assert from "node:assert/strict";
import { resolveExit, runBacktest, type Bar } from "./backtest.js";
import { validateLevels } from "./position-levels.js";

const bar = (time: number, o: number, h: number, l: number, c: number): Bar => ({ time, open: o, high: h, low: l, close: c });

test("stop wins when one bar touches both levels", () => {
  const r = resolveExit("BUY", 99, 102, [bar(1, 100, 103, 98, 100)]);
  assert.deepEqual([r.reason, r.price], ["STOP", 99]);
});
test("target, short side and timeout exits", () => {
  assert.equal(resolveExit("BUY", 99, 102, [bar(1, 100, 101, 99.5, 100), bar(2, 100, 102.5, 100, 102)]).reason, "TARGET");
  assert.equal(resolveExit("SELL", 101, 98, [bar(1, 100, 100.5, 97.5, 98)]).reason, "TARGET");
  const t = resolveExit("BUY", 90, 110, [bar(1, 100, 101, 99, 100.5), bar(2, 100.5, 101, 100, 100.7)]);
  assert.deepEqual([t.reason, t.index, t.price], ["TIMEOUT", 1, 100.7]);
});

const series = (n: number) => Array.from({ length: n }, (_, i) => {
  const c = 100 + i * 0.12 + Math.sin(i / 3) * 0.9;
  return bar(i * 60_000, c - 0.1, c + 0.35, c - 0.35, c);
});
test("backtest is deterministic and internally consistent", () => {
  for (const strategy of ["trend", "momentum", "volatility", "scalping"] as const) {
    const a = runBacktest(series(300), { strategy }), b = runBacktest(series(300), { strategy });
    assert.deepEqual(a, b);
    assert.equal(a.equityCurve.length, a.trades + 1);
    assert.ok(a.maxDrawdownPct >= 0 && a.maxDrawdownPct <= 100);
    assert.ok(a.wins <= a.trades);
    assert.ok(Math.abs(a.endEquity - a.equityCurve[a.equityCurve.length - 1]!) < 1e-9);
    assert.ok(Math.abs(a.returnPct - ((a.endEquity - 10_000) / 10_000) * 100) < 1e-9);
  }
  assert.ok(runBacktest(series(300), { strategy: "momentum" }).trades > 0);
});
test("backtest never trades without enough history", () => {
  assert.equal(runBacktest(series(31), { strategy: "trend" }).trades, 0);
});
test("fees reduce results", () => {
  const free = runBacktest(series(300), { strategy: "momentum", feeBps: 0, slippageBps: 0 });
  const paid = runBacktest(series(300), { strategy: "momentum", feeBps: 20, slippageBps: 5 });
  assert.ok(paid.endEquity <= free.endEquity);
});

const long = { side: "BUY", entry_price_i: 100, stop_price_i: 95, take_profit_i: null };
const short = { side: "SELL", entry_price_i: 100, stop_price_i: 105, take_profit_i: null };
test("stop can be tightened but never loosened", () => {
  assert.equal(validateLevels(long, 97, undefined).ok, true);
  assert.equal(validateLevels(long, 101, undefined).ok, true, "locking in profit is allowed");
  assert.equal(validateLevels(long, 90, undefined).ok, false);
  assert.equal(validateLevels(short, 103, undefined).ok, true);
  assert.equal(validateLevels(short, 110, undefined).ok, false);
});
test("take-profit must be on the profit side, and values must be valid", () => {
  assert.equal(validateLevels(long, null, 110).ok, true);
  assert.equal(validateLevels(long, null, 99).ok, false);
  assert.equal(validateLevels(short, null, 90).ok, true);
  assert.equal(validateLevels(short, null, 101).ok, false);
  assert.equal(validateLevels(long, 0, undefined).ok, false);
  assert.equal(validateLevels(long, 1.5, undefined).ok, false);
});
