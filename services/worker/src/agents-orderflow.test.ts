import test from "node:test";
import assert from "node:assert/strict";
import { runDemoAgentCycle } from "./agents.js";
import { clearFlowCache } from "./orderflow-data.js";

/** A bullish fake exchange with timestamps relative to "now" so the freshness gate passes. */
function bullishFetch(now: number): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const ok = (b: unknown) => ({ ok: true, status: 200, json: async () => b }) as Response;
    if (url.includes("depth")) {
      const bids = Array.from({ length: 80 }, (_, i) => [(99.995 - i * 0.01).toFixed(3), i === 5 ? "500" : "25"]);
      const asks = Array.from({ length: 80 }, (_, i) => [(100.005 + i * 0.01).toFixed(3), "10"]);
      return ok({ bids, asks });
    }
    if (url.includes("aggTrades")) return ok(Array.from({ length: 80 }, (_, i) => ({ p: String(100 + (0.04 * i) / 79), q: "1", T: now - 20_000 - (79 - i) * 3000, m: !(Math.floor((i + 1) * 0.78 + 1e-9) > Math.floor(i * 0.78 + 1e-9)) })));
    return ok(Array.from({ length: 120 }, (_, i) => { const c = 88 + i * 0.1; return [now - (120 - i) * 60000, String(c - 0.05), String(c + 0.15), String(c - 0.15), String(c), "100", 0, 0, 0, "60"]; }));
  }) as typeof fetch;
}

function fakeDb(strategies: string[], calls: string[] = []) {
  const rows = (sql: string, kind: "first" | "all") => {
    calls.push(sql);
    if (sql.includes("FROM global_controls")) return kind === "first" ? { enabled: 1, emergency_stop: 0 } : { results: [] };
    if (sql.includes("FROM account_state")) return { mode: "DEMO", demo_equity_i: 10_000 * 1e10 };
    if (sql.includes("FROM risk_limits")) return { max_risk_per_trade_bps: 50, max_notional_exposure_bps: 20_000 };
    if (sql.includes("FROM market_watchlist")) return { results: [{ venue: "BINANCE", symbol: "BTCUSDT" }] };
    if (sql.includes("FROM strategy_controls")) return { results: strategies.map((strategy_id) => ({ strategy_id })) };
    return kind === "first" ? null : { results: [] };   // ticks, positions, orders: nothing stored
  };
  return { prepare: (sql: string) => ({ bind: () => ({ first: async () => rows(sql, "first"), all: async () => rows(sql, "all"), run: async () => ({}) }) }) } as never;
}

test("order-flow agent produces a signal and sends it through sizing into the order pipeline", async () => {
  clearFlowCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = bullishFetch(Date.now());
  try {
    const r = await runDemoAgentCycle(fakeDb(["order-flow"]), "u1") as { status: string; activeStrategies: string[]; flow: Array<{ signal: boolean; composite: number; blockedBy: string[] }>; signals: Array<{ strategy: string; side: string }>; orders: Array<{ status: string; code?: string; strategy?: string }> };
    assert.equal(r.status, "evaluated");
    assert.deepEqual(r.activeStrategies, ["order-flow"]);
    assert.equal(r.flow.length, 1);
    assert.equal(r.flow[0]!.signal, true, "blocked by: " + JSON.stringify(r.flow[0]!.blockedBy));
    assert.equal(r.signals[0]!.strategy, "order-flow"); assert.equal(r.signals[0]!.side, "BUY");
    // The fake DB holds no market tick, so the real order pipeline refuses it: proof the signal reached submitDemoOrder (and its risk engine).
    assert.equal(r.orders.length, 1);
    assert.equal(r.orders[0]!.status, "rejected");
    assert.equal(r.orders[0]!.code, "NO_MARKET_DATA");
  } finally { globalThis.fetch = realFetch; }
});

test("with the strategy disabled, no exchange data is requested", async () => {
  clearFlowCache();
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => { fetched++; throw new Error("must not fetch"); }) as typeof fetch;
  try {
    const r = await runDemoAgentCycle(fakeDb([]), "u1") as { status: string };
    assert.equal(r.status, "idle");
    assert.equal(fetched, 0);
  } finally { globalThis.fetch = realFetch; }
});

test("an exchange outage degrades to 'no signal' without failing the cycle", async () => {
  clearFlowCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("network down"); }) as typeof fetch;
  try {
    const r = await runDemoAgentCycle(fakeDb(["order-flow"]), "u1") as { status: string; flow: Array<{ signal: boolean; errors: string[] }>; orders: unknown[] };
    assert.equal(r.status, "evaluated");
    assert.equal(r.flow[0]!.signal, false);
    assert.ok(r.flow[0]!.errors.length >= 3);
    assert.equal(r.orders.length, 0);
  } finally { globalThis.fetch = realFetch; }
});
