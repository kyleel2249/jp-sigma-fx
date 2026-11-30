import test from "node:test";
import assert from "node:assert/strict";
import { describeFlow, flowSignal } from "./orderflow-signal.js";
import { analyzeOrderFlow, type Book, type FlowTrade, type Level } from "./orderflow.js";
import type { Bar } from "./ta.js";

const T0 = 1_700_000_000_000;
const book = (bq: number, aq: number, bidWall = 0, askWall = 0): Book => {
  const bids: Level[] = [], asks: Level[] = [];
  for (let i = 1; i <= 80; i++) { bids.push({ price: +(100 - i * 0.01 + 0.005).toFixed(4), qty: i === 6 && bidWall ? bidWall : bq }); asks.push({ price: +(100 + i * 0.01 - 0.005).toFixed(4), qty: i === 6 && askWall ? askWall : aq }); }
  return { bids, asks };
};
const trades = (share: number, end: number): FlowTrade[] => Array.from({ length: 80 }, (_, i) => ({ time: T0 + (i / 79) * 280_000, price: 100 + ((end - 100) * i) / 79, qty: 1, buy: Math.floor((i + 1) * share + 1e-9) > Math.floor(i * share + 1e-9) }));
const bars = (n: number, start: number, step: number): Bar[] => Array.from({ length: n }, (_, i) => { const c = start + i * step; return { time: i * 60000, open: c - step / 2, high: c + 0.15, low: c - 0.15, close: c, volume: 100 }; });
const tf = (start: number, step: number) => ({ "5m": bars(120, start, step), "15m": bars(120, start, step), "1h": bars(120, start, step), "4h": bars(120, start, step) });
const flat = (): Bar[] => Array.from({ length: 40 }, (_, i) => ({ time: i * 60000, open: 100, high: 100.2, low: 99.8, close: 100.05, volume: 100 }));

test("a passing bullish analysis becomes a valid integer-scaled agent signal", () => {
  const a = analyzeOrderFlow({ book: book(25, 10, 500), trades: trades(0.78, 100.04), bars1m: flat(), tfBars: tf(88, 0.1), now: T0 + 285_000 });
  const s = flowSignal(a, "BINANCE", "BTCUSDT")!;
  assert.ok(s, "signal expected: " + JSON.stringify(a.gates.filter((g) => !g.ok)));
  assert.equal(s.strategy, "order-flow"); assert.equal(s.side, "BUY");
  assert.ok(Number.isSafeInteger(s.entryI) && s.stopI < s.entryI && s.takeProfitI > s.entryI);
  assert.ok(s.confidence >= 0.65 && s.confidence <= 0.92, "meets the agent confidence floor");
  assert.match(s.reason, /^order-flow BUY/);
  assert.match(s.reason, /5m↑/);
});
test("no signal when any gate fails", () => {
  const a = analyzeOrderFlow({ book: book(25, 10, 500), trades: trades(0.78, 100.04), bars1m: flat(), tfBars: tf(112, -0.1), now: T0 + 285_000 });
  assert.equal(flowSignal(a, "BINANCE", "BTCUSDT"), null);
  assert.match(describeFlow(a), /order-flow/);
});
test("prices too large to scale safely are refused", () => {
  const a = analyzeOrderFlow({ book: book(25, 10, 500), trades: trades(0.78, 100.04), bars1m: flat(), tfBars: tf(88, 0.1), now: T0 + 285_000 });
  const big = { ...a, plan: { ...a.plan!, entry: 5e6, stop: 4.9e6, takeProfit: 5.2e6 } };
  assert.equal(flowSignal(big, "BINANCE", "X"), null);
  const inverted = { ...a, plan: { ...a.plan!, stop: a.plan!.entry + 1 } };
  assert.equal(flowSignal(inverted, "BINANCE", "X"), null);
});
