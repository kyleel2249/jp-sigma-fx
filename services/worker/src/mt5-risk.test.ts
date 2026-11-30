import test from "node:test";
import assert from "node:assert/strict";
import { floorToStep, planMt5Order, type Mt5PlanInput } from "./mt5-risk.js";
import { bridgeOrigin, mt5Configured } from "./mt5-client.js";
import { findDef, validateValue } from "./secret-store.js";

const base = (): Mt5PlanInput => ({
  account: { demo: true, equity: 10_000, profit: 0 } as Mt5PlanInput["account"],
  quote: { symbol: "EURUSD", side: "BUY", lossPerLot: 210, notionalPerLot: 110_010, marginPerLot: 1100, marginFree: 10_000, spreadBps: 0.9, tickAgeMs: 100, volumeMin: 0.01, volumeStep: 0.01, volumeMax: 1 } as Mt5PlanInput["quote"],
  positions: [], stats: { todayRealized: 0, consecutiveLosses: 0 },
  limits: { max_daily_loss_bps: 300, max_drawdown_bps: 800, max_open_positions: 3, max_risk_per_trade_bps: 50, max_notional_exposure_bps: 20_000 },
  peakEquity: 10_000, globalEnabled: true, emergencyStop: false,
});
const code = (patch: (i: Mt5PlanInput) => void) => { const i = base(); patch(i); const r = planMt5Order(i); return r.approved ? "APPROVED" : r.code; };

test("sizes by the tighter of risk and exposure", () => {
  const r = planMt5Order(base());
  assert.ok(r.approved);
  // risk allows 50/210 = 0.238 lots, exposure allows 20000/110010 = 0.181 lots
  assert.equal(r.volume, 0.18);
  assert.ok(Math.abs(r.riskAmount - 37.8) < 0.01);
  const wide = base(); wide.quote.lossPerLot = 1000;
  const w = planMt5Order(wide); assert.ok(w.approved); assert.equal(w.volume, 0.05);
});
test("large accounts and notionals stay within integer precision", () => {
  const i = base(); i.account.equity = 5_000_000; i.peakEquity = 5_000_000; i.quote.notionalPerLot = 400_000; i.quote.lossPerLot = 2000; i.quote.marginFree = 5_000_000; i.quote.volumeMax = 10;
  assert.ok(planMt5Order(i).approved);
});
test("every protection blocks", () => {
  assert.equal(code((i) => { i.account.demo = false; }), "REAL_ACCOUNT_LOCKED");
  assert.equal(code((i) => { i.emergencyStop = true; }), "EMERGENCY_STOP");
  assert.equal(code((i) => { i.globalEnabled = false; }), "TRADING_DISABLED");
  assert.equal(code((i) => { i.quote.tickAgeMs = null; }), "STALE_MARKET_DATA");
  assert.equal(code((i) => { i.quote.tickAgeMs = 60_000; }), "STALE_MARKET_DATA");
  assert.equal(code((i) => { i.quote.spreadBps = 40; }), "SPREAD_TOO_WIDE");
  assert.equal(code((i) => { i.stats.consecutiveLosses = 4; }), "CONSECUTIVE_LOSS_LOCKOUT");
  assert.equal(code((i) => { i.stats.todayRealized = -301; }), "DAILY_LOSS_LIMIT");
  assert.equal(code((i) => { i.account.profit = -301; }), "DAILY_LOSS_LIMIT");
  assert.equal(code((i) => { i.peakEquity = 11_000; }), "DRAWDOWN_LIMIT");
  assert.equal(code((i) => { i.positions = [1, 2, 3].map((n) => ({ symbol: "S" + n, notional: 10 }) as never); }), "POSITION_LIMIT");
  assert.equal(code((i) => { i.positions = [{ symbol: "EURUSD", notional: 10 } as never]; }), "POSITION_ALREADY_OPEN");
  assert.equal(code((i) => { i.positions = [{ symbol: "X", notional: null } as never]; }), "EXPOSURE_UNKNOWN");
  assert.equal(code((i) => { i.positions = [{ symbol: "X", notional: 19_900 } as never]; }), "SIZE_BELOW_MINIMUM");
  assert.equal(code((i) => { i.requestedVolume = 0.5; }), "EXPOSURE_LIMIT");
  assert.equal(code((i) => { i.requestedVolume = 0.1; i.quote.lossPerLot = 600; }), "TRADE_RISK_LIMIT");
  assert.equal(code((i) => { i.requestedVolume = 0.015; }), "VOLUME_STEP");
  assert.equal(code((i) => { i.quote.marginFree = 1; }), "INSUFFICIENT_MARGIN");
  assert.equal(code((i) => { i.quote.lossPerLot = Number.NaN; }), "INVALID_MARKET_DATA");
});
test("floorToStep", () => {
  assert.equal(floorToStep(0.3, 0.1), 0.3);
  assert.equal(floorToStep(0.299, 0.01), 0.29);
  assert.equal(floorToStep(-1, 0.01), 0);
});
test("bridge URL and secret rules", () => {
  assert.equal(bridgeOrigin("https://mt5.example.com/"), "https://mt5.example.com");
  assert.equal(bridgeOrigin("http://127.0.0.1:8765"), "http://127.0.0.1:8765");
  for (const v of ["http://mt5.example.com", "https://u:p@x.com", "https://x.com/path", "https://x.com?a=1", "ftp://x", "nonsense", 5]) assert.equal(bridgeOrigin(v), null, String(v));
  assert.equal(mt5Configured({ MT5_BRIDGE_URL: "https://x.com", MT5_BRIDGE_SECRET: "short" }), false);
  assert.equal(validateValue(findDef("MT5_BRIDGE_SECRET")!, "a".repeat(31)).ok, false);
  assert.equal(validateValue(findDef("MT5_BRIDGE_SECRET")!, "a".repeat(32)).ok, true);
  assert.deepEqual(validateValue(findDef("MT5_BRIDGE_URL")!, "https://x.com/"), { ok: true, value: "https://x.com" });
  assert.equal(validateValue(findDef("MT5_BRIDGE_URL")!, "http://x.com").ok, false);
});
