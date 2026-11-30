import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOrderFlow, bookImbalance, bookSpreadBps, buildPlan, detectAbsorption, detectRejection, detectWalls, FLOW_CFG, midPrice, mtfConfirms, mtfTrend, normalizeBook, tfTrend, volumeDelta, type Book, type FlowTrade, type Level } from "./orderflow.js";
import type { Bar } from "./ta.js";

/** Symmetric 80-level book around `mid`: 0.01 spacing, uniform size, with optional overrides by price index. */
function makeBook(mid = 100, bidQty = 10, askQty = 10, bidOverrides: Record<number, number> = {}, askOverrides: Record<number, number> = {}): Book {
  const bids: Level[] = [], asks: Level[] = [];
  for (let i = 1; i <= 80; i++) {
    bids.push({ price: +(mid - 0.005 - i * 0.01 + 0.01).toFixed(4), qty: bidOverrides[i] ?? bidQty });
    asks.push({ price: +(mid + 0.005 + i * 0.01 - 0.01).toFixed(4), qty: askOverrides[i] ?? askQty });
  }
  return { bids, asks };
}
const trade = (t: number, price: number, qty: number, buy: boolean): FlowTrade => ({ time: t, price, qty, buy });
const T0 = 1_700_000_000_000;
function makeTrades(n: number, buyShare: number, startPrice = 100, endPrice = 100, qty = 1, spanMs = 280_000): FlowTrade[] {
  // Buys are spread evenly through the window (Bresenham), so a 50% share really is balanced over time.
  return Array.from({ length: n }, (_, i) => trade(T0 + (i / (n - 1)) * spanMs, startPrice + ((endPrice - startPrice) * i) / (n - 1), qty, Math.floor((i + 1) * buyShare + 1e-9) > Math.floor(i * buyShare + 1e-9)));
}
const bar = (i: number, o: number, h: number, l: number, c: number, v = 100): Bar => ({ time: i * 60_000, open: o, high: h, low: l, close: c, volume: v });
const trendBars = (n: number, start: number, step: number, range = 0.3): Bar[] => Array.from({ length: n }, (_, i) => { const c = start + i * step; return bar(i, c - step / 2, c + range / 2, c - range / 2, c); });

test("normalizeBook sorts, drops bad levels and rejects crossed books", () => {
  const b = normalizeBook({ bids: [{ price: 99, qty: 1 }, { price: 100, qty: 2 }, { price: NaN, qty: 1 }, { price: 98, qty: 0 }], asks: [{ price: 102, qty: 1 }, { price: 101, qty: 1 }] })!;
  assert.deepEqual(b.bids.map((l) => l.price), [100, 99]);
  assert.deepEqual(b.asks.map((l) => l.price), [101, 102]);
  assert.equal(normalizeBook({ bids: [{ price: 101, qty: 1 }], asks: [{ price: 100, qty: 1 }] }), null);
  assert.equal(normalizeBook({ bids: [], asks: [{ price: 100, qty: 1 }] }), null);
  assert.equal(midPrice(b), 100.5);
  assert.ok(Math.abs(bookSpreadBps(b) - 99.5) < 0.1);
});

test("imbalance is signed, bounded and distance-weighted", () => {
  const sym = bookImbalance(makeBook());
  assert.ok(Math.abs(sym.weighted) < 0.01 && Math.abs(sym.top5) < 0.01, "a symmetric book is near zero (notional is price-weighted)");
  const bidHeavy = bookImbalance(makeBook(100, 30, 10));
  assert.ok(bidHeavy.weighted > 0.4 && bidHeavy.weighted <= 1 && bidHeavy.top5 > 0.4);
  assert.ok(bookImbalance(makeBook(100, 10, 30)).weighted < -0.4);
  // Huge size far from the touch should barely move the weighted figure compared with the same size next to the touch.
  const far = bookImbalance(makeBook(100, 10, 10, { 70: 500 })).weighted, near = bookImbalance(makeBook(100, 10, 10, { 3: 500 })).weighted;
  assert.ok(near > far * 3, `near ${near} far ${far}`);
});

test("walls are detected as outsized clusters and absent in a uniform book", () => {
  assert.deepEqual(detectWalls(makeBook()), { bids: [], asks: [] });
  const w = detectWalls(makeBook(100, 10, 10, { 6: 400 }));
  assert.equal(w.asks.length, 0);
  assert.equal(w.bids.length, 1);
  assert.equal(w.bids[0]!.side, "BID");
  assert.ok(w.bids[0]!.multiple >= FLOW_CFG.wallMultiple && w.bids[0]!.distanceBps > 3 && w.bids[0]!.distanceBps < 10);
  const both = detectWalls(makeBook(100, 10, 10, { 6: 400 }, { 20: 400 }));
  assert.equal(both.asks.length, 1);
  assert.ok(both.asks[0]!.distanceBps > both.bids[0]!.distanceBps);
  assert.deepEqual(detectWalls({ bids: [{ price: 99, qty: 1 }], asks: [{ price: 101, qty: 1 }] }), { bids: [], asks: [] }, "too few levels to judge");
});

test("volume delta measures aggressor imbalance over the window", () => {
  assert.equal(volumeDelta(makeTrades(10, 1)), null, "below the minimum trade count");
  const all = volumeDelta(makeTrades(60, 1))!;
  assert.equal(all.ratio, 1); assert.equal(all.sellVol, 0); assert.equal(all.trades, 60);
  const none = volumeDelta(makeTrades(60, 0))!;
  assert.equal(none.ratio, -1);
  const mixed = volumeDelta(makeTrades(100, 0.7))!;
  assert.ok(mixed.ratio > 0.3 && mixed.ratio < 0.5, "ratio " + mixed.ratio);
  assert.equal(mixed.cvd.length, 12);
  assert.ok(Math.abs(mixed.cvd[11]! - mixed.delta) < 1e-6, "cvd ends at the total delta");
  const moving = volumeDelta(makeTrades(60, 0.5, 100, 100.2))!;
  assert.ok(moving.priceChangeBps > 15 && moving.priceChangeBps < 25);
});
test("volume delta ignores trades outside the window and bad rows", () => {
  const old = makeTrades(30, 0).map((t) => ({ ...t, time: t.time - 3_600_000 }));
  const d = volumeDelta([...old, ...makeTrades(40, 1), { time: NaN, price: 1, qty: 1, buy: true }, { time: T0, price: -1, qty: 1, buy: true }])!;
  assert.equal(d.ratio, 1); assert.equal(d.trades, 40);
});

test("absorption: selling that price shrugs off is bullish, falling price is not", () => {
  const book = makeBook(100, 10, 10, { 6: 400 });
  const walls = detectWalls(book);
  const sellHeavy = volumeDelta(makeTrades(80, 0.25, 100, 100.01))!;
  const ev = detectAbsorption(sellHeavy, walls, 8);
  assert.equal(ev.length, 1);
  assert.equal(ev[0]!.side, "BUY"); assert.equal(ev[0]!.kind, "ABSORPTION");
  assert.ok(ev[0]!.strength > 0.5, "strength " + ev[0]!.strength);
  const falling = volumeDelta(makeTrades(80, 0.25, 100, 99.9))!;
  assert.deepEqual(detectAbsorption(falling, walls, 8), [], "price fell with the sellers: no absorption");
  const buyHeavy = volumeDelta(makeTrades(80, 0.75, 100, 99.99))!;
  assert.equal(detectAbsorption(buyHeavy, detectWalls(makeBook(100, 10, 10, {}, { 6: 400 })), 8)[0]!.side, "SELL");
  assert.deepEqual(detectAbsorption(volumeDelta(makeTrades(80, 0.5))!, walls, 8), [], "balanced flow");
});

test("rejection: long lower wick on volume is bullish; the forming bar is ignored", () => {
  const flat = Array.from({ length: 40 }, (_, i) => bar(i, 100, 100.2, 99.8, 100.05));
  const withReject = [...flat.slice(0, 37), bar(37, 100, 100.1, 98.8, 100.05, 260), bar(38, 100, 100.2, 99.8, 100.05), bar(39, 100, 100.2, 99.8, 100.05)];
  const ev = detectRejection(withReject, { bids: [], asks: [] });
  assert.equal(ev.length, 1); assert.equal(ev[0]!.side, "BUY"); assert.equal(ev[0]!.kind, "REJECTION");
  // same pattern on the LAST (still forming) bar must not count
  const forming = [...flat.slice(0, 39), bar(39, 100, 100.1, 98.8, 100.05, 260)];
  assert.deepEqual(detectRejection(forming, { bids: [], asks: [] }), []);
  const upper = [...flat.slice(0, 37), bar(37, 100, 101.3, 99.9, 99.95, 260), bar(38, 100, 100.2, 99.8, 100.05), bar(39, 100, 100.2, 99.8, 100.05)];
  assert.equal(detectRejection(upper, { bids: [], asks: [] })[0]!.side, "SELL");
  assert.deepEqual(detectRejection(flat.slice(0, 10), { bids: [], asks: [] }), [], "too little history");
  const lowVol = [...flat.slice(0, 37), bar(37, 100, 100.1, 98.8, 100.05, 90), bar(38, 100, 100.2, 99.8, 100.05), bar(39, 100, 100.2, 99.8, 100.05)];
  assert.deepEqual(detectRejection(lowVol, { bids: [], asks: [] }), [], "wick without volume is ignored");
});

test("timeframe trend and multi-timeframe confirmation", () => {
  assert.equal(tfTrend(trendBars(100, 90, 0.1))!.dir, "UP");
  assert.equal(tfTrend(trendBars(100, 110, -0.1))!.dir, "DOWN");
  assert.equal(tfTrend(Array.from({ length: 100 }, (_, i) => bar(i, 100, 100.1, 99.9, 100)))!.dir, "FLAT");
  assert.equal(tfTrend(trendBars(30, 90, 0.1)), null, "needs 60 bars");
  const up = { "5m": trendBars(100, 90, 0.1), "15m": trendBars(100, 90, 0.1), "1h": trendBars(100, 90, 0.1), "4h": trendBars(100, 90, 0.1) };
  const m = mtfTrend(up);
  assert.equal(m.bias, 1); assert.equal(m.perTf.length, 4);
  assert.equal(mtfConfirms(m, "BUY").ok, true);
  assert.equal(mtfConfirms(m, "SELL").ok, false);
  const mixed = mtfTrend({ ...up, "1h": trendBars(100, 110, -0.1) });
  assert.equal(mtfConfirms(mixed, "BUY").ok, false);
  assert.match(mtfConfirms(mixed, "BUY").detail, /1h trend opposes/);
  assert.equal(mtfConfirms(mtfTrend({ "5m": up["5m"] }), "BUY").ok, false, "one timeframe is not enough");
});

test("trade plan: wall-aware stop, opposing-wall target and reward/risk floor", () => {
  const none = buildPlan("BUY", 100, 2, { bids: [], asks: [] }, 0.3);
  assert.equal(none.valid, true);
  assert.ok(Math.abs(none.rewardRisk - 2) < 1e-9 && none.stop < 100 && none.takeProfit > 100);
  const short = buildPlan("SELL", 100, 2, { bids: [], asks: [] }, 0.3);
  assert.ok(short.stop > 100 && short.takeProfit < 100);
  const wall = { side: "BID" as const, price: 99.4, qty: 1, notional: 1, distanceBps: 60, multiple: 6, share: 0.2 };
  const wallPlan = buildPlan("BUY", 100, 2, { bids: [wall], asks: [] }, 0.3);
  assert.ok(wallPlan.stop < 99.4, "stop sits beyond the protective wall");
  const block = { side: "ASK" as const, price: 100.3, qty: 1, notional: 1, distanceBps: 30, multiple: 8, share: 0.3 };
  const blocked = buildPlan("BUY", 100, 2, { bids: [], asks: [block] }, 0.3);
  assert.equal(blocked.valid, false);
  assert.match(blocked.reason!, /blocks the path/);
  const far = { ...block, price: 101.2, distanceBps: 120 };
  const farPlan = buildPlan("BUY", 100, 2, { bids: [], asks: [far] }, 0.3);
  assert.equal(farPlan.valid, true);
  assert.ok(farPlan.takeProfit < 101.2 && farPlan.takeProfit > 100.5);
});

// ---------- end to end
const upTf = () => ({ "5m": trendBars(120, 88, 0.1), "15m": trendBars(120, 88, 0.1), "1h": trendBars(120, 88, 0.1), "4h": trendBars(120, 88, 0.1) });
const downTf = () => ({ "5m": trendBars(120, 112, -0.1), "15m": trendBars(120, 112, -0.1), "1h": trendBars(120, 112, -0.1), "4h": trendBars(120, 112, -0.1) });
const flat1m = (): Bar[] => Array.from({ length: 40 }, (_, i) => bar(i, 100, 100.2, 99.8, 100.05));
const now = T0 + 285_000;

test("bullish setup: every component agrees and the signal passes all gates", () => {
  const a = analyzeOrderFlow({ book: makeBook(100, 25, 10, { 6: 500 }), trades: makeTrades(80, 0.78, 100, 100.04), bars1m: flat1m(), tfBars: upTf(), now });
  assert.equal(a.ok, true, JSON.stringify(a.gates.filter((g) => !g.ok)));
  assert.equal(a.side, "BUY");
  assert.ok(a.composite >= FLOW_CFG.entryScore, "composite " + a.composite);
  assert.ok(["CONFIRMED", "HIGH"].includes(a.grade));
  assert.equal(a.direction, "BULLISH");
  assert.equal(a.components.length, 5);
  assert.ok(Math.abs(a.components.reduce((s, c) => s + c.weight, 0) - 1) < 1e-9);
  assert.ok(a.plan!.valid && a.plan!.stop < a.mid! && a.plan!.takeProfit > a.mid!);
  assert.ok(a.confidence > 0.7 && a.confidence <= 0.92);
  assert.ok(a.walls.bids.length === 1);
});
test("bearish setup mirrors the bullish one", () => {
  const a = analyzeOrderFlow({ book: makeBook(100, 10, 25, {}, { 6: 500 }), trades: makeTrades(80, 0.22, 100, 99.96), bars1m: flat1m(), tfBars: downTf(), now });
  assert.equal(a.ok, true, JSON.stringify(a.gates.filter((g) => !g.ok)));
  assert.equal(a.side, "SELL"); assert.equal(a.direction, "BEARISH");
  assert.ok(a.plan!.stop > a.mid! && a.plan!.takeProfit < a.mid!);
});
test("trend filter blocks a flow signal that fights the higher timeframes", () => {
  const a = analyzeOrderFlow({ book: makeBook(100, 25, 10, { 6: 500 }), trades: makeTrades(80, 0.78, 100, 100.04), bars1m: flat1m(), tfBars: downTf(), now });
  assert.equal(a.ok, false);
  assert.equal(a.side, null);
  assert.equal(a.gates.find((g) => g.name === "Trend")!.ok, false);
});
test("neutral flow produces no signal", () => {
  const a = analyzeOrderFlow({ book: makeBook(), trades: makeTrades(80, 0.5), bars1m: flat1m(), tfBars: { "5m": flat1m(), "15m": flat1m() }, now });
  assert.equal(a.ok, false); assert.equal(a.grade, "NONE"); assert.equal(a.direction, "NEUTRAL");
});
test("missing data degrades safely with warnings instead of throwing", () => {
  const a = analyzeOrderFlow({ book: null, trades: [], bars1m: [], tfBars: {}, now });
  assert.equal(a.ok, false);
  assert.ok(a.warnings.length >= 2);
  assert.equal(a.plan, null);
  assert.equal(a.gates.find((g) => g.name === "Data")!.ok, false);
});
test("stale trades and wide spreads fail their gates", () => {
  const stale = analyzeOrderFlow({ book: makeBook(100, 25, 10, { 6: 500 }), trades: makeTrades(80, 0.78, 100, 100.04), bars1m: flat1m(), tfBars: upTf(), now: now + 10 * 60_000 });
  assert.equal(stale.gates.find((g) => g.name === "Freshness")!.ok, false);
  assert.equal(stale.ok, false);
  const wide = makeBook(100, 25, 10, { 6: 500 });
  wide.asks = wide.asks.map((l) => ({ ...l, price: l.price + 0.3 }));
  const w = analyzeOrderFlow({ book: wide, trades: makeTrades(80, 0.78, 100, 100.04), bars1m: flat1m(), tfBars: upTf(), now });
  assert.equal(w.gates.find((g) => g.name === "Spread")!.ok, false);
  assert.equal(w.ok, false);
});
test("analysis is pure: deterministic and does not mutate inputs", () => {
  const inp = { book: makeBook(100, 25, 10, { 6: 500 }), trades: makeTrades(80, 0.78, 100, 100.04), bars1m: flat1m(), tfBars: upTf(), now };
  const snapshot = JSON.stringify(inp);
  const a = analyzeOrderFlow(inp), b = analyzeOrderFlow(inp);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(inp), snapshot);
});
