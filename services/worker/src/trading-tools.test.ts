import test from "node:test";
import assert from "node:assert/strict";
import { resolveExit, runBacktest, type Bar } from "./backtest.js";
import { buildPerformance, MONEY, type OrderRow } from "./analytics.js";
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

const order = (id: string, symbol: string, fee: number, pnl: number, at: string, status = "FILLED"): OrderRow => ({ client_order_id: id, symbol, venue: "BINANCE", status, fee_i: fee * MONEY, realized_pnl_i: pnl * MONEY, filled_at: at, created_at: at });
test("performance report builds equity, win rate and breakdowns from the ledger", () => {
  const r = buildPerformance([
    order("agent-1", "BTCUSDT", 1, 0, "2026-11-01T10:00:00Z"), order("close-a", "BTCUSDT", 1, 30, "2026-11-01T11:00:00Z"),
    order("agent-2", "ETHUSDT", 1, 0, "2026-11-02T10:00:00Z"), order("close-b", "ETHUSDT", 1, -10, "2026-11-02T10:30:00Z"),
    order("x", "ETHUSDT", 1, 0, "2026-11-02T12:00:00Z", "REJECTED"),
  ]);
  assert.equal(r.trades, 2); assert.equal(r.wins, 1); assert.equal(r.winRate, 0.5);
  assert.equal(r.netPnl, -1 + 30 - 1 - 10); assert.equal(r.fees, 4);
  assert.equal(r.profitFactor, 3); assert.equal(r.best, 30); assert.equal(r.worst, -10);
  assert.deepEqual(r.equityCurve, [0, -1, 29, 28, 18]);
  assert.equal(r.maxDrawdown, 11);
  assert.deepEqual(r.bySymbol.map((s) => [s.symbol, s.pnl]), [["BTCUSDT", 30], ["ETHUSDT", -10]]);
  assert.deepEqual(r.byDay.map((d) => d.day), ["2026-11-01", "2026-11-02"]);
});
test("empty ledger gives an empty, safe report", () => {
  const r = buildPerformance([]);
  assert.deepEqual([r.trades, r.winRate, r.profitFactor, r.best], [0, null, null, null]);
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
