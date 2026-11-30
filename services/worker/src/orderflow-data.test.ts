import test from "node:test";
import assert from "node:assert/strict";
import { analyzeLive, clearFlowCache, loadFlowInputs, parseBinanceAggTrades, parseBinanceDepth, parseBitgetDepth, parseBitgetFills } from "./orderflow-data.js";

test("binance depth and agg-trade parsing (aggressor = not buyer-maker)", () => {
  const book = parseBinanceDepth({ lastUpdateId: 1, bids: [["99.9", "2"], ["99.8", "0"], ["x", "1"]], asks: [["100.1", "3"]] })!;
  assert.deepEqual(book.bids, [{ price: 99.9, qty: 2 }]);
  assert.deepEqual(book.asks, [{ price: 100.1, qty: 3 }]);
  assert.equal(parseBinanceDepth({ bids: [], asks: [["1", "1"]] }), null);
  assert.equal(parseBinanceDepth(null), null);
  const t = parseBinanceAggTrades([{ a: 1, p: "100.5", q: "0.2", T: 1700000000000, m: false }, { p: "100.4", q: "0.1", T: 1700000000100, m: true }, { p: "bad", q: "1", T: 1, m: true }, null]);
  assert.deepEqual(t.map((x) => x.buy), [true, false]);
  assert.equal(t[0]!.price, 100.5);
  assert.deepEqual(parseBinanceAggTrades({}), []);
});
test("bitget depth and fills parsing (side is the taker side)", () => {
  const book = parseBitgetDepth({ code: "00000", data: { asks: [["100.2", "4"]], bids: [["100.0", "5"]], ts: "1" } })!;
  assert.equal(book.asks[0]!.qty, 4);
  assert.equal(parseBitgetDepth({ code: "40001", data: {} }), null);
  assert.equal(parseBitgetDepth({ code: "00000", data: { asks: [], bids: [] } }), null);
  const f = parseBitgetFills({ code: "00000", data: [{ price: "100.1", size: "1", side: "buy", ts: "1700000000000" }, { price: "100.0", size: "2", side: "Sell", ts: "1700000000500" }] });
  assert.deepEqual(f.map((x) => x.buy), [true, false]);
  assert.deepEqual(parseBitgetFills({ code: "1", data: [] }), []);
});

/** Fake exchange: serves a plausible book/trades/candles so the whole loader and analysis can run offline. */
function fakeFetch(opts: { failDepth?: boolean; failTrades?: boolean; failCandles?: boolean } = {}, calls: string[] = []): typeof fetch {
  const now = 1_700_000_000_000;
  return (async (input: RequestInfo | URL) => {
    const url = String(input); calls.push(url);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    const bad = () => ({ ok: false, status: 503, json: async () => ({}) }) as Response;
    if (url.includes("depth")) {
      if (opts.failDepth) return bad();
      const bids = Array.from({ length: 60 }, (_, i) => [(99.99 - i * 0.01).toFixed(2), i === 5 ? "400" : "10"]), asks = Array.from({ length: 60 }, (_, i) => [(100.01 + i * 0.01).toFixed(2), "10"]);
      return ok(url.includes("bitget") ? { code: "00000", data: { bids, asks } } : { bids, asks });
    }
    if (url.includes("aggTrades") || url.includes("fills")) {
      if (opts.failTrades) return bad();
      const rows = Array.from({ length: 60 }, (_, i) => url.includes("bitget") ? { price: "100", size: "1", side: i % 4 ? "buy" : "sell", ts: String(now - (60 - i) * 4000) } : { p: "100", q: "1", T: now - (60 - i) * 4000, m: i % 4 === 0 });
      return ok(url.includes("bitget") ? { code: "00000", data: rows } : rows);
    }
    if (opts.failCandles) return bad();
    const rows = Array.from({ length: 120 }, (_, i) => { const c = 90 + i * 0.1; return [now - (120 - i) * 60000, String(c - 0.05), String(c + 0.15), String(c - 0.15), String(c), "100", 0, 0, 0, "60"]; });
    return ok(url.includes("bitget") ? { code: "00000", data: rows } : rows);
  }) as typeof fetch;
}

test("loader fetches book, trades and five timeframes in parallel", async () => {
  const calls: string[] = [];
  const { inputs, errors } = await loadFlowInputs("BINANCE", "BTCUSDT", fakeFetch({}, calls), 1_700_000_000_000);
  assert.deepEqual(errors, []);
  assert.equal(calls.length, 7);
  assert.ok(inputs.book && inputs.trades.length === 60 && inputs.bars1m.length > 0);
  assert.deepEqual(Object.keys(inputs.tfBars).sort(), ["15m", "1h", "4h", "5m"]);
  assert.ok(inputs.bars1m[0]!.takerBuy !== undefined, "binance candles carry taker-buy volume");
  assert.ok(calls.some((u) => u.includes("granularity") === false));
});
test("bitget requests use the upper-case hour granularity", async () => {
  const calls: string[] = [];
  await loadFlowInputs("BITGET", "BTCUSDT", fakeFetch({}, calls));
  assert.ok(calls.some((u) => u.includes("granularity=1H")) && calls.some((u) => u.includes("granularity=4H")));
  assert.ok(!calls.some((u) => /granularity=(1h|4h)\b/.test(u)));
});
test("a failing source is reported and the rest still loads", async () => {
  const a = await loadFlowInputs("BINANCE", "BTCUSDT", fakeFetch({ failDepth: true }));
  assert.equal(a.inputs.book, null);
  assert.ok(a.errors.some((e) => e.startsWith("depth")));
  assert.ok(a.inputs.trades.length > 0);
  const b = await loadFlowInputs("BINANCE", "BTCUSDT", fakeFetch({ failCandles: true }));
  assert.equal(Object.keys(b.inputs.tfBars).length, 0);
  assert.equal(b.errors.filter((e) => e.startsWith("candles")).length, 5);
});
test("analyzeLive returns an analysis, degrades without throwing, and caches briefly", async () => {
  clearFlowCache();
  const calls: string[] = [];
  const f = fakeFetch({}, calls);
  const r1 = await analyzeLive("BINANCE", "ETHUSDT", { fetchImpl: f, now: 1_700_000_000_000 });
  const n = calls.length;
  const r2 = await analyzeLive("BINANCE", "ETHUSDT", { fetchImpl: f, now: 1_700_000_002_000 });
  assert.equal(calls.length, n, "second call within 4s hits the cache");
  assert.equal(r1, r2);
  await analyzeLive("BINANCE", "ETHUSDT", { fetchImpl: f, now: 1_700_000_010_000 });
  assert.ok(calls.length > n, "after the TTL it refetches");
  assert.equal(r1.analysis.walls.bids.length, 1, "the 400-size level is a bid wall");
  assert.equal(r1.analysis.mtf.perTf.length, 4);
  const down = await analyzeLive("BITGET", "ETHUSDT", { fetchImpl: fakeFetch({ failDepth: true, failTrades: true, failCandles: true }), useCache: false });
  assert.equal(down.analysis.ok, false);
  assert.ok(down.errors.length >= 3 && down.analysis.warnings.length >= 1);
});
