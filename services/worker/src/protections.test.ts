import test from "node:test";
import assert from "node:assert/strict";
import { consecutiveLosses, evaluateRisk, MONEY_SCALE, spreadBps, type RiskInput } from "./risk.js";
import { enforceDemoExits, exitTrigger } from "./exits.js";

const unit = Number(MONEY_SCALE);
const base: RiskInput = {
  equityI: 10_000 * unit, dailyRealizedPnlI: 0, peakEquityI: 10_000 * unit, openPositions: 0, maxDailyLossBps: 300, maxDrawdownBps: 800,
  maxOpenPositions: 3, maxRiskPerTradeBps: 50, maxNotionalExposureBps: 20_000, currentExposureI: 0, quantityI: 1 * unit,
  entryPriceI: 100 * unit, stopPriceI: 95 * unit, dataAgeMs: 100, maxDataAgeMs: 15_000, globalEnabled: true, emergencyStop: false, mode: "DEMO", liveUnlocked: false,
};
const code = (i: RiskInput) => { const r = evaluateRisk(i); return r.approved ? "OK" : r.code; };

test("spread and loss-streak checks are optional and do not change existing behaviour", () => {
  assert.equal(code(base), "OK");
  assert.equal(code({ ...base, spreadBps: 500 }), "OK", "no limit given, check skipped");
});
test("wide spread is rejected, normal spread passes", () => {
  assert.equal(code({ ...base, spreadBps: 20, maxSpreadBps: 15 }), "SPREAD_TOO_WIDE");
  assert.equal(code({ ...base, spreadBps: 15, maxSpreadBps: 15 }), "OK");
  assert.equal(code({ ...base, spreadBps: NaN, maxSpreadBps: 15 }), "INVALID_INPUT");
});
test("loss-streak lockout", () => {
  assert.equal(code({ ...base, consecutiveLosses: 4, maxConsecutiveLosses: 4 }), "CONSECUTIVE_LOSS_LOCKOUT");
  assert.equal(code({ ...base, consecutiveLosses: 3, maxConsecutiveLosses: 4 }), "OK");
  assert.equal(code({ ...base, consecutiveLosses: -1, maxConsecutiveLosses: 4 }), "INVALID_INPUT");
});
test("emergency stop still takes precedence over the new checks", () => {
  assert.equal(code({ ...base, emergencyStop: true, spreadBps: 99, maxSpreadBps: 15 }), "EMERGENCY_STOP");
});

const now = Date.parse("2026-11-29T12:00:00Z");
const row = (pnl: number, hoursAgo: number) => ({ realized_pnl_i: pnl, filled_at: new Date(now - hoursAgo * 3_600_000).toISOString() });
test("consecutiveLosses counts the current streak only, within the cool-down window", () => {
  assert.equal(consecutiveLosses([row(-1, 0.1), row(-1, 0.5), row(5, 1), row(-1, 2)], now), 2);
  assert.equal(consecutiveLosses([row(5, 0.1), row(-1, 0.5)], now), 0);
  assert.equal(consecutiveLosses([row(-1, 0.1), row(-1, 7)], now), 1, "older than 6h is ignored");
  assert.equal(consecutiveLosses([], now), 0);
  assert.equal(consecutiveLosses([{ realized_pnl_i: -1, filled_at: null }], now), 0);
});
test("spreadBps", () => {
  assert.equal(spreadBps(99, 101), 200);
  assert.equal(spreadBps(null, 101), 0);
  assert.equal(spreadBps(101, 99), 0);
  assert.equal(spreadBps(100_000, 100_010), 1);
});

const long = { side: "BUY", stop_price_i: 95, take_profit_i: 110 }, short = { side: "SELL", stop_price_i: 105, take_profit_i: 90 };
test("exit triggers for long and short", () => {
  assert.equal(exitTrigger(long, 100), null);
  assert.equal(exitTrigger(long, 95), "STOP");
  assert.equal(exitTrigger(long, 94), "STOP");
  assert.equal(exitTrigger(long, 110), "TARGET");
  assert.equal(exitTrigger(short, 105), "STOP");
  assert.equal(exitTrigger(short, 90), "TARGET");
  assert.equal(exitTrigger(short, 100), null);
  assert.equal(exitTrigger({ ...long, take_profit_i: null }, 500), null);
  assert.equal(exitTrigger(long, 0), null);
  assert.equal(exitTrigger(long, 1.5), null);
});

function fakeDb(positions: unknown[], tick: unknown) {
  return { prepare: (sql: string) => ({ bind: () => ({ all: async () => ({ results: positions }), first: async () => (sql.includes("market_ticks") ? tick : null), run: async () => ({}) }) }),
    batch: async () => { throw new Error("close must not be attempted"); } } as never;
}
test("enforcer ignores stale ticks, missing ticks and untouched levels", async () => {
  const pos = [{ id: "p1", uid: "u", venue: "BINANCE", symbol: "BTCUSDT", side: "BUY", stop_price_i: 95, take_profit_i: 110 }];
  assert.deepEqual(await enforceDemoExits(fakeDb(pos, { price_i: 90, event_time: new Date(Date.now() - 120_000).toISOString() }), "u"), []);
  assert.deepEqual(await enforceDemoExits(fakeDb(pos, null), "u"), []);
  assert.deepEqual(await enforceDemoExits(fakeDb(pos, { price_i: 100, event_time: new Date().toISOString() }), null), []);
  assert.deepEqual(await enforceDemoExits(fakeDb([], null), null), []);
});
test("enforcer reports a failed close instead of throwing", async () => {
  const pos = [{ id: "p1", uid: "u", venue: "BINANCE", symbol: "BTCUSDT", side: "BUY", stop_price_i: 95, take_profit_i: 110 }];
  const res = await enforceDemoExits(fakeDb(pos, { price_i: 90, event_time: new Date().toISOString() }), "u");
  assert.equal(res.length, 1);
  assert.deepEqual([res[0]!.reason, res[0]!.closed], ["STOP", false]);
});
